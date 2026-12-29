import CoreGraphics
import XCTest
@testable import PointerCore

final class AskBarTests: XCTestCase {
    private let display = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let size = CGSize(width: 260, height: 34)

    func testOnlyGesturesThatCanHighlightAreAskedAbout() {
        var gesture = SelectionGesture()
        XCTAssertFalse(gesture.up(at: .zero, clicks: 2, shift: false), "a button let go without its press")
        gesture.down(at: .zero)
        XCTAssertFalse(gesture.up(at: CGPoint(x: 2, y: 1), clicks: 1, shift: false), "a plain click")
        gesture.down(at: .zero)
        XCTAssertTrue(gesture.up(at: CGPoint(x: 40, y: 0), clicks: 1, shift: false))
        gesture.down(at: .zero)
        XCTAssertTrue(gesture.up(at: .zero, clicks: 2, shift: false))
        gesture.down(at: .zero)
        XCTAssertTrue(gesture.up(at: .zero, clicks: 1, shift: true))
    }

    func testARestIsOfferedOncePerPlaceAndNotAfterAClick() {
        var rest = RestWatch()
        let place = CGPoint(x: 100, y: 100)
        XCTAssertFalse(rest.moved(to: place, at: 0))
        XCTAssertFalse(rest.moved(to: place, at: 0.5))
        XCTAssertTrue(rest.moved(to: CGPoint(x: 101, y: 100), at: 0.8))
        XCTAssertFalse(rest.moved(to: place, at: 5))
        XCTAssertFalse(rest.moved(to: CGPoint(x: 300, y: 100), at: 6))
        rest.dismiss()
        XCTAssertFalse(rest.moved(to: CGPoint(x: 300, y: 100), at: 9))
    }

    func testTheBarStaysOnTheDisplayAndOffTheWords() {
        let words = CGRect(x: 200, y: 300, width: 400, height: 20)
        let above = AskBarPlacement.origin(size: size, subject: .text, target: words, pointer: CGPoint(x: 600, y: 310), display: display)
        XCTAssertEqual(above, CGPoint(x: 200, y: 300 - 8 - 34))
        let top = AskBarPlacement.origin(size: size, subject: .text, target: CGRect(x: 1400, y: 10, width: 30, height: 20), pointer: .zero, display: display)
        XCTAssertGreaterThan(top.y, 30, "below the words where there is no room above")
        for target in [nil, words, display.insetBy(dx: -50, dy: -900), CGRect(x: 5_000, y: 5_000, width: 10, height: 10)] {
            for subject in [AskSubject.text, .image] {
                for pointer in [CGPoint(x: 1, y: 1), CGPoint(x: 1439, y: 899)] {
                    let origin = AskBarPlacement.origin(size: size, subject: subject, target: target, pointer: pointer, display: display)
                    XCTAssertTrue(display.contains(CGRect(origin: origin, size: size)), "\(origin)")
                }
            }
        }
    }

    func testOnlyTheSiteOfAnAddressIsKept() {
        XCTAssertEqual(AskBrowsers.site(of: "https://www.Example.com/a?token=secret"), "example.com")
        for none in [nil, "", "file:///etc/hosts", "about:blank", "javascript:1"] { XCTAssertNil(AskBrowsers.site(of: none)) }
        XCTAssertTrue(AskBrowsers.includes("com.apple.Safari"))
        XCTAssertTrue(AskBrowsers.includes("com.google.Chrome"))
        XCTAssertFalse(AskBrowsers.includes("com.apple.mail"))
        XCTAssertFalse(AskBrowsers.includes(nil))
    }

    func testHighlightedWordsAreCutAndBlanksAreNothing() {
        XCTAssertNil(AskText(nil))
        XCTAssertNil(AskText(" \n\u{FFFC} "))
        XCTAssertEqual(AskText("  hello\nthere ")?.text, "hello\nthere")
        let long = AskText(String(repeating: "a", count: 9_000))
        XCTAssertEqual(long?.text.count, AskText.limit)
        XCTAssertEqual(long?.cut, true)
    }

    func testAnOfferNeverCarriesTheWords() throws {
        let line = PointerEvent.barOffer(id: 3, .text, site: "example.com", windowTitle: "News").line
        XCTAssertEqual(line, #"{"id":3,"site":"example.com","type":"bar-offer","what":"text","windowTitle":"News"}"#)
        let capture = PointCapture(id: 1, point: .zero, display: display, path: [], app: nil, windowTitle: nil, element: nil, startElement: nil, action: .explain, selection: AskText("hello"))
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(PointerEvent.capture(capture).line.utf8)) as? [String: Any])
        XCTAssertEqual(sent["what"] as? String, "text")
        XCTAssertEqual(sent["action"] as? String, "explain")
        XCTAssertEqual(sent["selection"] as? String, "hello")
        XCTAssertNil(sent["cut"])
    }

    func testCommands() {
        XCTAssertEqual(PointerCommand.parse(#"{"type":"modes","hold":false,"bar":true}"#), .modes(hold: false, bar: true))
        XCTAssertEqual(PointerCommand.parse(#"{"type":"bar-show","id":4}"#), .barShow(id: 4))
        XCTAssertNil(PointerCommand.parse(#"{"type":"bar-show"}"#))
    }
}
