// Renders the Home Screen widget views at each family's point size, for PR
// evidence and a quick visual check. Uses the preview fixtures, never the
// product path. PNGs go to $WIDGET_SNAPSHOT_DIR (or the temp directory).
import SwiftUI
import XCTest
import CompanionCore

@MainActor
final class HomeWidgetRenderTests: XCTestCase {
    // iPhone (6.1–6.3") widget sizes in points. Extra-large portrait is
    // 4×6 cells: the large widget's width, about one and a half times its height.
    private let sizes: [(HomeWidgetSize, CGSize)] = [
        (.small, CGSize(width: 170, height: 170)),
        (.medium, CGSize(width: 364, height: 170)),
        (.large, CGSize(width: 364, height: 382)),
        (.extraLargePortrait, CGSize(width: 364, height: 594)),
    ]

    private var outputDirectory: URL {
        let path = ProcessInfo.processInfo.environment["WIDGET_SNAPSHOT_DIR"] ?? NSTemporaryDirectory()
        return URL(fileURLWithPath: path, isDirectory: true)
    }

    func testRenderEveryFamily() throws {
        try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)
        let fixture = HomeWidgetPreviewFixtures.snapshot
        for (size, points) in sizes {
            try render(ApprovalsWidgetView(snapshot: fixture, sizeOverride: size), points, "approvals-\(size.rawValue)")
            try render(BotsWidgetView(snapshot: fixture, sizeOverride: size), points, "bots-\(size.rawValue)")
        }
        try render(ApprovalsWidgetView(snapshot: .unpaired, sizeOverride: .small), sizes[0].1, "approvals-small-unpaired")
        // StandBy and CarPlay draw small widgets on black with no container.
        try render(ApprovalsWidgetView(snapshot: fixture, sizeOverride: .small), sizes[0].1, "approvals-small-standby", standby: true)
    }

    private func render<V: View>(_ view: V, _ points: CGSize, _ name: String, standby: Bool = false) throws {
        let framed = view
            .padding(16)
            .frame(width: points.width, height: points.height)
            .background {
                if standby { Color.black } else {
                    LinearGradient(colors: [Color(hex: "#15121F"), Color(hex: "#0B0A10")], startPoint: .top, endPoint: .bottom)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: standby ? 0 : 22, style: .continuous))
            .padding(12)
            .background(Color(hex: "#3A3F58"))
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage, "render \(name)")
        let data = try XCTUnwrap(image.pngData())
        let url = outputDirectory.appendingPathComponent("\(name).png")
        try data.write(to: url)
        print("WIDGET_SNAPSHOT \(url.path)")
    }
}
