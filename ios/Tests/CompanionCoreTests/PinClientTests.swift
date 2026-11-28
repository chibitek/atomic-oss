import Foundation
import XCTest
@testable import CompanionCore

private final class PinRequestStub: URLProtocol {
    static var responseBody = Data()
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        let response = HTTPURLResponse(
            url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count >= 0 else { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class PinClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        PinRequestStub.capturedRequest = nil
        PinRequestStub.capturedBody = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PinRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testUnpinsABotThroughTheBroadPatchRoute() async throws {
        PinRequestStub.responseBody = Data("""
        {"bot":{
          "id":"bot-1","threadId":"thread-1","name":"Scout","title":"Researcher",
          "description":"Finds evidence.","notifications":true,"color":"blue","unread":false,
          "modelSelection":{"instanceId":"codex","model":"gpt-5"},"createdAt":1
        }}
        """.utf8)

        let updated = try await client.setBotPinned(botId: "bot-1", pinned: false)

        XCTAssertEqual(PinRequestStub.capturedRequest?.httpMethod, "PATCH")
        XCTAssertEqual(PinRequestStub.capturedRequest?.url?.path, "/api/bots/bot-1")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PinRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["pinned"] as? Bool, false)
        XCTAssertEqual(updated.id, "bot-1")
    }

    func testUnpinsARoomThroughTheGroupPatchRoute() async throws {
        PinRequestStub.responseBody = Data("""
        {"group":{
          "id":"room-1","threadId":"thread-1","name":"Everyone",
          "memberIds":[],"defaultResponder":{"kind":"everyone"},
          "bulletin":"","unread":false,"createdAt":1
        }}
        """.utf8)

        let updated = try await client.setGroupPinned(groupId: "room-1", pinned: false)

        XCTAssertEqual(PinRequestStub.capturedRequest?.httpMethod, "PATCH")
        XCTAssertEqual(PinRequestStub.capturedRequest?.url?.path, "/api/groups/room-1")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(PinRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["pinned"] as? Bool, false)
        XCTAssertEqual(updated.id, "room-1")
    }
}
