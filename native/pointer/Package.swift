// swift-tools-version:6.2
import PackageDescription

// No packages from elsewhere: only Apple's own frameworks. What the person says is heard by Atomic Speech.app.
let package = Package(
    name: "pointer",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "pointer-helper", targets: ["PointerHelper"])],
    targets: [
        .target(name: "PointerCore"),
        .executableTarget(name: "PointerHelper", dependencies: ["PointerCore"]),
        .testTarget(name: "PointerCoreTests", dependencies: ["PointerCore"]),
    ],
    swiftLanguageModes: [.v5]
)
