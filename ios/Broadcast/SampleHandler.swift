import Foundation
import ReplayKit
import os

/// The ReplayKit broadcast extension. It encodes the screen and app audio and hands the
/// frames to the shared code (mirrorStart / mirrorVideo / mirrorAudio, generated from
/// src/mirror.ts), which finds the TV, opens its browser and streams to it.
final class SampleHandler: RPBroadcastSampleHandler {
    private var video: VideoEncoder?
    private var audio: AudioEncoder?

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        // 1080p needs more of the extension's ~50 MB; fall back to 720p when memory is short.
        let full = os_proc_available_memory() >= 25 * 1024 * 1024
        let width = full ? 1920 : 1280
        let height = full ? 1080 : 720
        let video = VideoEncoder(width: width, height: height) { data, host, key, sps, pps in
            DispatchQueue.main.async { mirrorVideo(data, host, key, sps, pps) }
        }
        let audio = AudioEncoder { frame, host in
            DispatchQueue.main.async { mirrorAudio(frame, host) }
        }
        self.video = video
        self.audio = audio
        onMain {
            uniKeyframeHook = { video.requestKeyframe() }
            uniBitrateHook = { bps in video.setBitrate(Int(bps)) }
            uniFinishHook = { [weak self] message in self?.end(message) }
            mirrorStart(Double(width), Double(height), true)
        }
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        switch sampleBufferType {
        case .video:
            video?.push(sampleBuffer)
        case .audioApp:
            audio?.push(sampleBuffer)
        default:
            break
        }
    }

    override func broadcastFinished() {
        video?.stop()
        audio?.stop()
        onMain { mirrorStop() }
    }

    /// The shared code ended the session (no TV, pairing refused, ...): stop and show why.
    private func end(_ message: String) {
        video?.stop()
        audio?.stop()
        let error = NSError(domain: "TVMirror", code: 1, userInfo: [
            NSLocalizedDescriptionKey: message,
            NSLocalizedFailureReasonErrorKey: message,
        ])
        finishBroadcastWithError(error)
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread {
            work()
        } else {
            DispatchQueue.main.async(execute: work)
        }
    }
}
