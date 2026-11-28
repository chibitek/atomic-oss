import Foundation
import XCTest
@testable import CompanionCore

private final class PointerRequestStub: URLProtocol {
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?
    static var status = 200
    static var reply = Data("{}".utf8)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = request.httpBody ?? request.httpBodyStream.flatMap { stream in
            stream.open()
            defer { stream.close() }
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 1_024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            return data
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.reply)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class ComputerPointerTests: XCTestCase {
    private func object(_ event: ComputerPointerEvent) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(event)) as! [String: Any]
    }

    func testTapEncodesOnlyTheContractFields() throws {
        let event = try XCTUnwrap(ComputerPointerEvent.at(.tap, point: CGPoint(x: 0.5, y: 0.25), frame: CGSize(width: 1920, height: 1080)))
        let json = try object(event)
        XCTAssertEqual(Set(json.keys), ["type", "action", "u", "v", "frameWidth", "frameHeight"])
        XCTAssertEqual(json["type"] as? String, "pointer")
        XCTAssertEqual(json["action"] as? String, "tap")
        XCTAssertEqual(json["u"] as? Double, 0.5)
        XCTAssertEqual(json["v"] as? Double, 0.25)
        XCTAssertEqual(json["frameWidth"] as? Int, 1920)
        XCTAssertEqual(json["frameHeight"] as? Int, 1080)
    }

    func testDisplayIsEchoedWhenTheFrameHadOne() throws {
        let event = try XCTUnwrap(ComputerPointerEvent.at(.tap, point: .zero, frame: CGSize(width: 10, height: 10), display: "primary"))
        XCTAssertEqual(try object(event)["display"] as? String, "primary")
    }

    func testDragCarriesWhereTheFingerLifted() throws {
        let event = try XCTUnwrap(ComputerPointerEvent.at(.drag, point: CGPoint(x: 0.1, y: 0.2), frame: CGSize(width: 100, height: 100), to: CGPoint(x: 0.9, y: 1.4)))
        let json = try object(event)
        XCTAssertEqual(json["action"] as? String, "drag")
        XCTAssertEqual(json["toU"] as? Double, 0.9)
        XCTAssertEqual(json["toV"] as? Double, 1)
    }

    func testScrollCarriesDirectionAndAmountClampedToTheContract() throws {
        let event = try XCTUnwrap(ComputerPointerEvent.at(.scroll, point: CGPoint(x: 0.4, y: 0.6), frame: CGSize(width: 1280, height: 800), direction: .down, amount: 99))
        let json = try object(event)
        XCTAssertEqual(json["action"] as? String, "scroll")
        XCTAssertEqual(json["direction"] as? String, "down")
        XCTAssertEqual(json["amount"] as? Int, 20)
    }

    func testFingerTravelBecomesAWheelDirection() {
        XCTAssertEqual(ComputerPointerEvent.scroll(forTravel: CGSize(width: 3, height: -120))?.direction, .down)
        XCTAssertEqual(ComputerPointerEvent.scroll(forTravel: CGSize(width: 3, height: -120))?.amount, 5)
        XCTAssertEqual(ComputerPointerEvent.scroll(forTravel: CGSize(width: 0, height: 48))?.direction, .up)
        XCTAssertEqual(ComputerPointerEvent.scroll(forTravel: CGSize(width: -96, height: 10))?.direction, .right)
        XCTAssertEqual(ComputerPointerEvent.scroll(forTravel: CGSize(width: 96, height: 10))?.direction, .left)
        XCTAssertNil(ComputerPointerEvent.scroll(forTravel: CGSize(width: 5, height: 5)))
        XCTAssertEqual(ComputerPointerEvent.scroll(forTravel: CGSize(width: 0, height: 9999))?.amount, 20)
    }

    func testSecondaryTapActionName() throws {
        let event = try XCTUnwrap(ComputerPointerEvent.at(.secondaryTap, point: .zero, frame: CGSize(width: 10, height: 10)))
        XCTAssertEqual(try object(event)["action"] as? String, "secondaryTap")
    }

    func testPointIsClampedAndEmptyFrameIsRefused() throws {
        let edge = try XCTUnwrap(ComputerPointerEvent.at(.tap, point: CGPoint(x: 1.0000001, y: -0.0000001), frame: CGSize(width: 100, height: 100)))
        XCTAssertEqual(edge.u, 1)
        XCTAssertEqual(edge.v, 0)
        XCTAssertNil(ComputerPointerEvent.at(.tap, point: CGPoint(x: 0.5, y: 0.5), frame: .zero))
    }

    func testEventRoundTrips() throws {
        let event = ComputerPointerEvent(action: .scroll, u: 0.1, v: 0.2, frameWidth: 640, frameHeight: 480, display: "primary", direction: .left, amount: 4)
        XCTAssertEqual(try JSONDecoder().decode(ComputerPointerEvent.self, from: JSONEncoder().encode(event)), event)
    }

    private func stubbedClient() -> (CompanionClient, URLSession) {
        PointerRequestStub.capturedRequest = nil
        PointerRequestStub.capturedBody = nil
        PointerRequestStub.status = 200
        PointerRequestStub.reply = Data("{}".utf8)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PointerRequestStub.self]
        let urlSession = URLSession(configuration: configuration)
        return (CompanionClient(connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810), token: "paired-token", session: urlSession), urlSession)
    }

    func testClientPostsTheEventToTheRemoteInputRoute() async throws {
        let (client, urlSession) = stubbedClient()
        defer { urlSession.invalidateAndCancel() }
        let event = ComputerPointerEvent(action: .tap, u: 0.3, v: 0.7, frameWidth: 1920, frameHeight: 1080)
        try await client.remotePointer(botId: "bot-1", event)
        let request = try XCTUnwrap(PointerRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/bots/bot-1/computer/remote-input")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        let body = try XCTUnwrap(PointerRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode(ComputerPointerEvent.self, from: body), event)
    }

    func testStaleFrameConflictIsDistinguishedFromOtherConflicts() async throws {
        let (client, urlSession) = stubbedClient()
        defer { urlSession.invalidateAndCancel() }
        let event = ComputerPointerEvent(action: .tap, u: 0, v: 0, frameWidth: 1, frameHeight: 1)
        PointerRequestStub.status = 409
        PointerRequestStub.reply = Data(#"{"error":"That picture is out of date","code":"stale-frame"}"#.utf8)
        do {
            try await client.remotePointer(botId: "bot-1", event)
            XCTFail("expected stale-frame")
        } catch is StaleFrameError {}
        PointerRequestStub.reply = Data(#"{"error":"Take control first"}"#.utf8)
        do {
            try await client.remotePointer(botId: "bot-1", event)
            XCTFail("expected a conflict")
        } catch let error as APIError {
            guard case .status(409, _) = error else { return XCTFail("wrong error \(error)") }
        }
    }

    func testClientRefusesABotIdThatCouldEscapeTheRoute() async {
        let client = CompanionClient(connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810), token: "t")
        let event = ComputerPointerEvent(action: .tap, u: 0, v: 0, frameWidth: 1, frameHeight: 1)
        do {
            try await client.remotePointer(botId: "../x", event)
            XCTFail("expected a bad URL")
        } catch {}
    }

    // MARK: Tap filter

    func testFirstTapIsDeliveredImmediately() {
        var filter = ComputerTapFilter()
        XCTAssertTrue(filter.shouldDeliver(at: CGPoint(x: 100, y: 100), now: 10))
    }

    func testSecondTapOfADoubleTapIsSwallowed() {
        var filter = ComputerTapFilter()
        XCTAssertTrue(filter.shouldDeliver(at: CGPoint(x: 100, y: 100), now: 10))
        XCTAssertFalse(filter.shouldDeliver(at: CGPoint(x: 104, y: 98), now: 10.15))
    }

    func testSlowOrFarTapsAreBothDelivered() {
        var filter = ComputerTapFilter()
        XCTAssertTrue(filter.shouldDeliver(at: CGPoint(x: 100, y: 100), now: 10))
        XCTAssertTrue(filter.shouldDeliver(at: CGPoint(x: 100, y: 100), now: 10.6))
        XCTAssertTrue(filter.shouldDeliver(at: CGPoint(x: 300, y: 300), now: 10.7))
    }
}
