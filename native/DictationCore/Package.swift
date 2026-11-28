// swift-tools-version: 6.0
// The pure, testable half of Atomic Dictation (native/AtomicDictation): text
// cleanup, the fail-closed auto-correct check, transcript integrity, the
// take state machine, hotkey specs, the insertion plan and the bridge
// protocol to Atomic. No AppKit, no audio, no dependencies, so
// `swift test --package-path native/DictationCore` runs anywhere Swift does.
import PackageDescription

let package = Package(
    name: "DictationCore",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "DictationCore", targets: ["DictationCore"]),
    ],
    targets: [
        .target(name: "DictationCore"),
        .testTarget(name: "DictationCoreTests", dependencies: ["DictationCore"]),
    ]
)
