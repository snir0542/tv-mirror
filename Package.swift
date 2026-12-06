// swift-tools-version:5.9
// The generated shared logic (build/ios, without the screen) as a package, so CI can
// check it against the TypeScript with `swift test` (ios/Tests/GoldenTests).
import PackageDescription

let package = Package(
    name: "TVMirrorLogic",
    platforms: [.macOS(.v13)],
    targets: [
        .target(
            name: "TVMirrorLogic",
            path: "build/ios/Sources/TVMirror",
            exclude: ["screen.swift", "ContentView.swift", "mirrorbutton.swift"]
        ),
        .testTarget(name: "GoldenTests", dependencies: ["TVMirrorLogic"], path: "ios/Tests/GoldenTests"),
    ]
)
