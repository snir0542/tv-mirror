import { swift } from 'uni'

swift`
import ReplayKit
import SwiftUI

struct MirrorButton: View {
    var body: some View {
        VStack(spacing: 8) {
            UniBroadcastPicker().frame(width: 72, height: 72)
            Text("לחצו על העיגול ואז ״התחל שידור״").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// The system broadcast button, set to this app's extension.
struct UniBroadcastPicker: UIViewRepresentable {
    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 72, height: 72))
        picker.showsMicrophoneButton = false
        picker.preferredExtension = Self.extensionId()
        return picker
    }

    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {}

    /// The extension's bundle id, read from the app bundle (installers can rename ids).
    static func extensionId() -> String? {
        guard let dir = Bundle.main.builtInPlugInsURL,
              let items = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) else { return nil }
        for url in items where url.pathExtension == "appex" {
            if let id = Bundle(url: url)?.bundleIdentifier { return id }
        }
        return nil
    }
}
`
