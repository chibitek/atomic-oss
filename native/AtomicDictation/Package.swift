// swift-tools-version: 6.0
// Atomic Dictation.app: the system-wide dictation helper bundled inside
// Atomic.app (docs/chibitek/system-dictation-plan.md, docs/chibitek/dictation.md).
// Built and bundled by electron/build-dictation-helper.mjs, arm64 only like
// Atomic Intelligence.app, signed with Atomic's Developer ID by
// electron-builder and notarized with the app.
//
// Pins:
//   FluidAudio 0.15.6 (Apache-2.0)  Parakeet TDT v3 on the Neural Engine, the
//                                   engine Mabel ships; the macOS 14 and 15
//                                   engine and an option on 26+.
import PackageDescription

let package = Package(
    name: "AtomicDictation",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "atomic-dictation", targets: ["AtomicDictation"]),
    ],
    dependencies: [
        .package(path: "../DictationCore"),
        .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.15.6"),
    ],
    targets: [
        .executableTarget(
            name: "AtomicDictation",
            dependencies: [
                "DictationCore",
                .product(name: "FluidAudio", package: "FluidAudio"),
            ],
            swiftSettings: [.swiftLanguageMode(.v5)],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("Carbon"),
                .linkedFramework("CoreML"),
                // SpeechAnalyzer's symbols are marked macOS 26, so they link
                // weakly and the helper still launches on macOS 14 and 15.
                .linkedFramework("Speech"),
            ]
        ),
        .testTarget(name: "AtomicDictationTests", dependencies: ["AtomicDictation"]),
    ]
)
