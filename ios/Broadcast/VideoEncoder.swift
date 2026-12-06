import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import QuartzCore
import ReplayKit
import VideoToolbox

/// H.264 for the TV page. ReplayKit sends a picture only when the screen changes, so the
/// last picture is encoded again on a fixed 30 fps grid. Every picture is fitted into
/// width x height with black bars, and turned upright when an app runs sideways.
/// Main profile, no B-frames, a keyframe every 15 frames (0.5 s), as the session expects.
final class VideoEncoder {
    typealias Output = (_ data: Bytes, _ host: Double, _ key: Bool, _ sps: Bytes, _ pps: Bytes) -> Void

    private let width: Int
    private let height: Int
    private let output: Output
    private let queue = DispatchQueue(label: "tvmirror.video")
    private var session: VTCompressionSession?
    private var transfer: VTPixelTransferSession?
    private var rotation: VTPixelRotationSession?
    private var pool: CVPixelBufferPool?
    private var rotated: CVPixelBuffer?
    private var latest: CVPixelBuffer?
    private var timer: DispatchSourceTimer?
    private var forceKey = true
    private var stopped = false
    private var bitrate = 3_000_000

    init(width: Int, height: Int, output: @escaping Output) {
        self.width = width
        self.height = height
        self.output = output
        queue.async { self.setUp() }
    }

    private func setUp() {
        var s: VTCompressionSession?
        VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
                                   encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil,
                                   outputCallback: nil, refcon: nil, compressionSessionOut: &s)
        guard let s else { return }
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_Main_AutoLevel)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: 15 as CFNumber)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: 0.5 as CFNumber)
        VTSessionSetProperty(s, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: 30 as CFNumber)
        session = s
        applyBitrate()
        VTCompressionSessionPrepareToEncodeFrames(s)

        var t: VTPixelTransferSession?
        VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &t)
        if let t { VTSessionSetProperty(t, key: kVTPixelTransferPropertyKey_ScalingMode, value: kVTScalingMode_Letterbox) }
        transfer = t

        var r: VTPixelRotationSession?
        VTPixelRotationSessionCreate(allocator: nil, pixelRotationSessionOut: &r)
        rotation = r

        let attributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
        ]
        CVPixelBufferPoolCreate(nil, [kCVPixelBufferPoolMinimumBufferCountKey as String: 3] as CFDictionary, attributes as CFDictionary, &pool)

        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / 30), leeway: .milliseconds(2))
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        self.timer = timer
    }

    /// A screen picture from ReplayKit: fit it into the output size and keep it for the next tick.
    func push(_ sampleBuffer: CMSampleBuffer) {
        guard let image = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        var orientation: UInt32 = 1
        if let value = CMGetAttachment(sampleBuffer, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber {
            orientation = value.uint32Value
        }
        queue.async {
            guard !self.stopped, let fitted = self.fit(image, orientation) else { return }
            self.latest = fitted
        }
    }

    private func fit(_ image: CVPixelBuffer, _ orientation: UInt32) -> CVPixelBuffer? {
        guard let transfer, let pool else { return nil }
        var source = image
        // EXIF 6 (right) and 8 (left): the app runs sideways; turn the picture upright.
        if orientation == 6 || orientation == 8, let rotation {
            let w = CVPixelBufferGetWidth(image)
            let h = CVPixelBufferGetHeight(image)
            if rotated == nil || CVPixelBufferGetWidth(rotated!) != h || CVPixelBufferGetHeight(rotated!) != w {
                var buffer: CVPixelBuffer?
                let attributes: [String: Any] = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()]
                CVPixelBufferCreate(nil, h, w, CVPixelBufferGetPixelFormatType(image), attributes as CFDictionary, &buffer)
                rotated = buffer
            }
            let angle = orientation == 6 ? kVTRotation_CW90 : kVTRotation_CCW90
            VTSessionSetProperty(rotation, key: kVTPixelRotationPropertyKey_Rotation, value: angle)
            if let rotated, VTPixelRotationSessionRotateImage(rotation, from: image, to: rotated) == noErr {
                source = rotated
            }
        }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        guard let out else { return nil }
        return VTPixelTransferSessionTransferImage(transfer, from: source, to: out) == noErr ? out : nil
    }

    private func tick() {
        guard !stopped, let session, let latest else { return }
        let now = CACurrentMediaTime()
        let pts = CMTime(seconds: now, preferredTimescale: 90000)
        var properties: CFDictionary?
        if forceKey {
            forceKey = false
            properties = [kVTEncodeFrameOptionKey_ForceKeyFrame as String: true] as CFDictionary
        }
        VTCompressionSessionEncodeFrame(session, imageBuffer: latest, presentationTimeStamp: pts,
                                        duration: CMTime(value: 1, timescale: 30), frameProperties: properties,
                                        infoFlagsOut: nil) { [weak self] status, _, sampleBuffer in
            guard status == noErr, let sampleBuffer, let self else { return }
            self.emit(sampleBuffer)
        }
    }

    private func emit(_ sampleBuffer: CMSampleBuffer) {
        guard let block = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
        let length = CMBlockBufferGetDataLength(block)
        var data = Bytes(repeating: 0, count: length)
        guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &data) == noErr else { return }
        var key = true
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
           let first = attachments.first, let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool {
            key = !notSync
        }
        var sps = Bytes()
        var pps = Bytes()
        if key, let format = CMSampleBufferGetFormatDescription(sampleBuffer) {
            sps = parameterSet(format, 0)
            pps = parameterSet(format, 1)
        }
        let host = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
        output(data, host, key, sps, pps)
    }

    private func parameterSet(_ format: CMFormatDescription, _ index: Int) -> Bytes {
        var pointer: UnsafePointer<UInt8>?
        var size = 0
        let status = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index,
                                                                        parameterSetPointerOut: &pointer, parameterSetSizeOut: &size,
                                                                        parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
        guard status == noErr, let pointer else { return Bytes() }
        return Bytes(UnsafeBufferPointer(start: pointer, count: size))
    }

    func requestKeyframe() {
        queue.async { self.forceKey = true }
    }

    func setBitrate(_ bitsPerSecond: Int) {
        queue.async {
            self.bitrate = bitsPerSecond
            self.applyBitrate()
        }
    }

    private func applyBitrate() {
        guard let session else { return }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: bitrate as CFNumber)
        let bytesPerSecond = Double(bitrate) / 8 * 1.5
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: [bytesPerSecond, 1.0] as CFArray)
    }

    func stop() {
        queue.async {
            self.stopped = true
            self.timer?.cancel()
            self.timer = nil
            if let session = self.session {
                VTCompressionSessionInvalidate(session)
            }
            self.session = nil
            self.latest = nil
        }
    }
}
