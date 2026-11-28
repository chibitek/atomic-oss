// The phone's remote control of This Mac: the picture must decode, and a tap
// must land on the same spot of the real screen, clamped inside it.
import XCTest
@testable import CompanionCore

final class RemoteFrameTests: XCTestCase {
    private func decode(_ json: String) throws -> RemoteFrame {
        try JSONDecoder().decode(RemoteFrame.self, from: Data(json.utf8))
    }

    func testDecodesJPEGAndMapsTapsToScreenPixels() throws {
        let frame = try decode(#"{"image":"data:image/jpeg;base64,anBn","width":2992,"height":1870}"#)
        XCTAssertEqual(frame.image, Data("jpg".utf8))
        let center = frame.screenPoint(CGPoint(x: 160, y: 100), in: CGSize(width: 320, height: 200))
        XCTAssertEqual([center.x, center.y], [1496, 935])
        let edge = frame.screenPoint(CGPoint(x: 400, y: -5), in: CGSize(width: 320, height: 200))
        XCTAssertEqual([edge.x, edge.y], [2991, 0])
    }

    func testDecodesTheFrameSizeAndDisplayTheHostEchoes() throws {
        let frame = try decode(#"{"image":"data:image/jpeg;base64,anBn","width":2992,"height":1870,"frameWidth":1496,"frameHeight":935,"display":"primary"}"#)
        XCTAssertEqual([frame.frameWidth, frame.frameHeight], [1496, 935])
        XCTAssertEqual(frame.display, "primary")
        let old = try decode(#"{"image":"data:image/jpeg;base64,anBn","width":10,"height":10}"#)
        XCTAssertNil(old.frameWidth)
        XCTAssertNil(old.display)
    }

    func testReadsTheHostOSAndTreatsAnOlderHostAsAMac() throws {
        let windows = try decode(#"{"image":"data:image/jpeg;base64,anBn","width":10,"height":10,"platform":"win32"}"#)
        XCTAssertEqual(windows.hostOS, .windows)
        let old = try decode(#"{"image":"data:image/jpeg;base64,anBn","width":10,"height":10}"#)
        XCTAssertEqual(old.hostOS, .macOS)
    }

    func testRefusesAnythingButAJPEGDataURI() {
        XCTAssertThrowsError(try decode(#"{"image":"https://x/y.jpg","width":1,"height":1}"#))
    }
}
