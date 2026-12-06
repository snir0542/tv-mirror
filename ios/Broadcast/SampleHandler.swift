import ReplayKit

/// The ReplayKit broadcast extension: receives the screen and app audio while mirroring.
final class SampleHandler: RPBroadcastSampleHandler {
    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {}

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {}

    override func broadcastFinished() {}
}
