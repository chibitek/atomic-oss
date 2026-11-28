import XCTest
@testable import CompanionCore

final class ComputerViewportTests: XCTestCase {
    // 16:9 desktop frame in a portrait phone and a landscape phone.
    let image = CGSize(width: 1920, height: 1080)
    let portrait = CGSize(width: 390, height: 700)
    let landscape = CGSize(width: 800, height: 390)

    func assertClose(_ a: CGPoint?, _ b: CGPoint, accuracy: CGFloat = 1e-6, file: StaticString = #filePath, line: UInt = #line) {
        guard let a else { return XCTFail("nil point", file: file, line: line) }
        XCTAssertEqual(a.x, b.x, accuracy: accuracy, file: file, line: line)
        XCTAssertEqual(a.y, b.y, accuracy: accuracy, file: file, line: line)
    }

    func testFitCenterMapsToFrameCenter() {
        let vp = ComputerViewport()
        assertClose(vp.framePoint(forViewPoint: CGPoint(x: 195, y: 350), container: portrait, image: image), CGPoint(x: 0.5, y: 0.5))
    }

    func testLetterboxBarsAreNotFramePoints() {
        let vp = ComputerViewport()
        // 390 wide -> frame is 219.4 tall, centered: bars above and below.
        XCTAssertNil(vp.framePoint(forViewPoint: CGPoint(x: 195, y: 10), container: portrait, image: image))
        XCTAssertNil(vp.framePoint(forViewPoint: CGPoint(x: 195, y: 690), container: portrait, image: image))
        assertClose(vp.framePoint(forViewPoint: CGPoint(x: 0, y: 350 - 109.6875), container: portrait, image: image), CGPoint(x: 0, y: 0))
    }

    func testPillarboxInLandscape() {
        let vp = ComputerViewport()
        // 390 tall -> frame 693.3 wide, bars left and right.
        XCTAssertNil(vp.framePoint(forViewPoint: CGPoint(x: 10, y: 195), container: landscape, image: image))
        assertClose(vp.framePoint(forViewPoint: CGPoint(x: 800 / 2 + 693.3333 / 2, y: 195), container: landscape, image: image), CGPoint(x: 1, y: 0.5), accuracy: 1e-4)
    }

    func testPinchKeepsAnchorFixed() {
        var vp = ComputerViewport()
        // Near the middle and deep enough that no axis is clamped.
        let anchor = CGPoint(x: 230, y: 360)
        let before = vp.framePoint(forViewPoint: anchor, container: portrait, image: image)!
        vp.pinch(factor: 6, anchor: anchor, container: portrait, image: image)
        XCTAssertEqual(vp.zoom, 6, accuracy: 1e-9)
        assertClose(vp.framePoint(forViewPoint: anchor, container: portrait, image: image), before, accuracy: 1e-6)
    }

    func testZoomClampsToRange() {
        var vp = ComputerViewport()
        vp.pinch(factor: 100, anchor: .zero, container: portrait, image: image)
        XCTAssertEqual(vp.zoom, ComputerViewport.maxZoom)
        vp.pinch(factor: 0.0001, anchor: .zero, container: portrait, image: image)
        XCTAssertEqual(vp.zoom, 1)
        XCTAssertTrue(vp.isFit)
    }

    func testPanFollowsFingerAndClampsToEdges() {
        var vp = ComputerViewport()
        vp.pinch(factor: 4, anchor: CGPoint(x: 195, y: 350), container: portrait, image: image)
        let p0 = vp.framePoint(forViewPoint: CGPoint(x: 195, y: 350), container: portrait, image: image)!
        vp.pan(by: CGSize(width: 40, height: 0), container: portrait, image: image)
        // Dragging right reveals content to the left.
        let p1 = vp.framePoint(forViewPoint: CGPoint(x: 195, y: 350), container: portrait, image: image)!
        XCTAssertLessThan(p1.x, p0.x)
        // Huge drag stops at the frame edge, never beyond it.
        vp.pan(by: CGSize(width: 100_000, height: 100_000), container: portrait, image: image)
        let left = vp.framePoint(forViewPoint: CGPoint(x: 0, y: 0), container: portrait, image: image)
        // Top-left of the view is now the frame's top-left edge or in the letterbox; the visible
        // span's left edge must be 0.
        let span = vp.visibleSpan(container: portrait, image: image)
        XCTAssertEqual(vp.center.x - span.width / 2, 0, accuracy: 1e-9)
        _ = left
    }

    func testDoubleTapTogglesFitAndZoomOnTappedPoint() {
        var vp = ComputerViewport()
        let tap = CGPoint(x: 100, y: 330)
        let target = vp.framePoint(forViewPoint: tap, container: portrait, image: image)!
        vp.toggleZoom(at: tap, container: portrait, image: image)
        XCTAssertEqual(vp.zoom, ComputerViewport.doubleTapZoom, accuracy: 1e-9)
        // Portrait 2.5x still shows the full height, so only x can hold the anchor.
        XCTAssertEqual(vp.framePoint(forViewPoint: tap, container: portrait, image: image)!.x, target.x, accuracy: 1e-6)
        vp.toggleZoom(at: tap, container: portrait, image: image)
        XCTAssertEqual(vp, ComputerViewport())
    }

    func testRotationKeepsZoomAndCenter() {
        var vp = ComputerViewport()
        vp.pinch(factor: 4, anchor: CGPoint(x: 100, y: 330), container: portrait, image: image)
        let center = vp.center
        // Same state, new container: the same frame point is in the middle.
        assertClose(vp.framePoint(forViewPoint: CGPoint(x: 400, y: 195), container: landscape, image: image), center, accuracy: 1e-6)
        XCTAssertEqual(vp.zoom, 4, accuracy: 1e-9)
    }

    func testRoundTripAtSeveralZoomLevels() {
        for zoom: CGFloat in [1, 2, 4, 8] {
            var vp = ComputerViewport()
            vp.pinch(factor: zoom, anchor: CGPoint(x: 120, y: 340), container: portrait, image: image)
            for f in [CGPoint(x: 0.5, y: 0.5), CGPoint(x: 0.4, y: 0.45), CGPoint(x: 0.55, y: 0.52)] {
                let v = vp.viewPoint(forFramePoint: f, container: portrait, image: image)
                if let back = vp.framePoint(forViewPoint: v, container: portrait, image: image) {
                    assertClose(back, f, accuracy: 1e-9)
                }
            }
        }
    }

    func testPointerEventWireShape() throws {
        let e = ComputerPointerEvent(action: .doubleTap, u: 0.25, v: 0.75, frameWidth: 1920, frameHeight: 1080)
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(e)) as! [String: Any]
        XCTAssertEqual(json["action"] as? String, "doubleTap")
        XCTAssertEqual(json["u"] as? Double, 0.25)
        XCTAssertEqual(json["frameWidth"] as? Int, 1920)
    }
}
