import AVFoundation
import CoreMedia
import Foundation

/// App audio to AAC-LC, 48 kHz stereo, one raw AAC frame (1024 samples) at a time, each
/// with the host time it starts at. ReplayKit sends nothing while apps are silent; the
/// shared session fills those gaps with silence.
final class AudioEncoder {
    typealias Output = (_ frame: Bytes, _ host: Double) -> Void

    private let output: Output
    private let queue = DispatchQueue(label: "tvmirror.audio")
    private let aacFormat: AVAudioFormat
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?
    private var pending: [AVAudioPCMBuffer] = []
    private var baseHost = 0.0
    private var packets = 0
    private var expectedHost = 0.0
    private var stopped = false

    init(output: @escaping Output) {
        self.output = output
        var aac = AudioStreamBasicDescription(
            mSampleRate: 48000, mFormatID: kAudioFormatMPEG4AAC, mFormatFlags: UInt32(MPEG4ObjectID.AAC_LC.rawValue),
            mBytesPerPacket: 0, mFramesPerPacket: 1024, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
        aacFormat = AVAudioFormat(streamDescription: &aac)!
    }

    func push(_ sampleBuffer: CMSampleBuffer) {
        queue.async { self.encode(sampleBuffer) }
    }

    func stop() {
        queue.async {
            self.stopped = true
            self.pending.removeAll()
            self.converter = nil
        }
    }

    private func encode(_ sampleBuffer: CMSampleBuffer) {
        guard !stopped, let description = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPointer = CMAudioFormatDescriptionGetStreamBasicDescription(description) else { return }
        var asbd = asbdPointer.pointee
        // ReplayKit's app audio is often big-endian 16-bit; convert from a native-endian copy.
        let bigEndian = asbd.mFormatFlags & kAudioFormatFlagIsBigEndian != 0
        if bigEndian { asbd.mFormatFlags &= ~kAudioFormatFlagIsBigEndian }
        guard let format = AVAudioFormat(streamDescription: &asbd) else { return }
        if inputFormat == nil || inputFormat! != format {
            inputFormat = format
            converter = AVAudioConverter(from: format, to: aacFormat)
            converter?.bitRate = 128_000
            pending.removeAll()
            baseHost = 0
        }
        let frames = AVAudioFrameCount(CMSampleBufferGetNumSamples(sampleBuffer))
        guard frames > 0, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
        pcm.frameLength = frames
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sampleBuffer, at: 0, frameCount: Int32(frames),
                                                           into: pcm.mutableAudioBufferList) == noErr else { return }
        if bigEndian && asbd.mBitsPerChannel == 16 { swap16(pcm) }

        let host = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
        // After a gap (silence), restart the timestamps from this buffer.
        if baseHost == 0 || abs(host - expectedHost) > 0.1 {
            baseHost = host
            packets = 0
            converter?.reset()
            pending.removeAll()
        }
        expectedHost = host + Double(frames) / format.sampleRate
        pending.append(pcm)
        drain()
    }

    private func swap16(_ pcm: AVAudioPCMBuffer) {
        let list = UnsafeMutableAudioBufferListPointer(pcm.mutableAudioBufferList)
        for buffer in list {
            guard let data = buffer.mData else { continue }
            let samples = data.assumingMemoryBound(to: UInt16.self)
            for i in 0..<Int(buffer.mDataByteSize / 2) { samples[i] = samples[i].byteSwapped }
        }
    }

    private func drain() {
        guard let converter else { return }
        while true {
            let out = AVAudioCompressedBuffer(format: aacFormat, packetCapacity: 8, maximumPacketSize: max(converter.maximumOutputPacketSize, 1536))
            var error: NSError?
            let status = converter.convert(to: out, error: &error) { _, inputStatus in
                if self.pending.isEmpty {
                    inputStatus.pointee = .noDataNow
                    return nil
                }
                inputStatus.pointee = .haveData
                return self.pending.removeFirst()
            }
            let count = Int(out.packetCount)
            if count > 0, let descriptions = out.packetDescriptions {
                let base = out.data.assumingMemoryBound(to: UInt8.self)
                for i in 0..<count {
                    let d = descriptions[i]
                    let frame = Bytes(UnsafeBufferPointer(start: base + Int(d.mStartOffset), count: Int(d.mDataByteSize)))
                    output(frame, baseHost + Double(packets) * 1024 / 48000)
                    packets += 1
                }
            }
            if status != .haveData || count == 0 { break }
        }
    }
}
