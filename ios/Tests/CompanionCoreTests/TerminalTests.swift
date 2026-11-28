import Foundation
import XCTest
@testable import CompanionCore

private final class TerminalStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var bodies: [Data] = []
    static var status = 200
    static var responseBody = Data()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requests.append(request)
        Self.bodies.append(Self.readBody(from: request) ?? Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1", headerFields: nil)!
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
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class TerminalTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        TerminalStub.requests = []
        TerminalStub.bodies = []
        TerminalStub.status = 200
        TerminalStub.responseBody = Data()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TerminalStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Test", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testOpenNamesAPlaceAndSize() async throws {
        TerminalStub.responseBody = Data(#"{"id":"t1","label":"Local VM"}"#.utf8)
        let opened = try await client.openTerminal(botId: "bot-1", place: .vm, threadId: "thread-1", cols: 60, rows: 24)
        XCTAssertEqual(opened, TerminalOpened(id: "t1", label: "Local VM"))
        let request = try XCTUnwrap(TerminalStub.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/bots/bot-1/terminal")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: TerminalStub.bodies[0]) as? [String: Any])
        XCTAssertEqual(body["place"] as? String, "vm")
        XCTAssertEqual(body["threadId"] as? String, "thread-1")
        XCTAssertEqual(body["cols"] as? Int, 60)
        XCTAssertEqual(body["rows"] as? Int, 24)
    }

    func testInputAndCloseUseTheSessionRoutes() async throws {
        TerminalStub.responseBody = Data(#"{"ok":true}"#.utf8)
        try await client.terminalInput(id: "t1", data: "ls\r")
        try await client.closeTerminal(id: "t1")
        XCTAssertEqual(TerminalStub.requests.map(\.httpMethod), ["POST", "DELETE"])
        XCTAssertEqual(TerminalStub.requests.map(\.url?.path), ["/api/terminal/t1/input", "/api/terminal/t1"])
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: TerminalStub.bodies[0]) as? [String: Any])
        XCTAssertEqual(body["data"] as? String, "ls\r")
    }

    func testRefusesIdsThatAreNotARoute() async {
        do {
            try await client.closeTerminal(id: "../bots")
            XCTFail("expected badURL")
        } catch {
            XCTAssertTrue(TerminalStub.requests.isEmpty)
        }
    }

    func testStreamYieldsFramesAndSkipsKeepalives() async throws {
        TerminalStub.responseBody = Data("{\"type\":\"output\",\"data\":\"$ \"}\n\n{\"type\":\"output\",\"data\":\"caf\u{e9}\\r\\n\"}\n{\"type\":\"exit\",\"code\":0,\"signal\":null}\n".utf8)
        var events: [TerminalEvent] = []
        for try await event in try client.terminalEvents(id: "t1", streamingSession: session) { events.append(event) }
        XCTAssertEqual(events, [.output("$ "), .output("caf\u{e9}\r\n"), .exit(code: 0)])
        let request = try XCTUnwrap(TerminalStub.requests.first)
        XCTAssertEqual(request.url?.path, "/api/terminal/t1/stream")
        XCTAssertEqual(request.timeoutInterval, 90)
    }

    func testStreamPassesTheComputersRefusalThrough() async {
        TerminalStub.status = 403
        TerminalStub.responseBody = Data(#"{"error":"terminal access is off for this device"}"#.utf8)
        do {
            for try await _ in try client.terminalEvents(id: "t1", streamingSession: session) {}
            XCTFail("expected a refusal")
        } catch {
            XCTAssertEqual(error.localizedDescription, "terminal access is off for this device")
        }
    }

    func testConfigFeaturesDecode() throws {
        let config = try JSONDecoder().decode(ConfigStatus.self, from: Data(#"{"features":{"terminal":true,"localTerminal":false}}"#.utf8))
        XCTAssertEqual(config.features, ConfigFeatures(terminal: true, localTerminal: false))
        let older = try JSONDecoder().decode(ConfigStatus.self, from: Data("{}".utf8))
        XCTAssertNil(older.features)
    }

    func testScreenDropsColourAndAppliesCarriageReturns() {
        var screen = TerminalScreen()
        screen.write("\u{1B}[1;32muser\u{1B}[0m$ ls\r\n")
        screen.write("a  b\r\n\u{1B}]0;title\u{07}progress 10%\rprogress 99%\r\n")
        screen.write("typo\u{08}\u{08}  \u{08}\u{08}")
        XCTAssertEqual(screen.lines, ["user$ ls", "a  b", "progress 99%", "ty  "])
    }

    func testScreenWaitsForAnEscapeSplitAcrossFrames() {
        var screen = TerminalScreen()
        screen.write("ok\u{1B}[3")
        screen.write("1mred\u{1B}[0m")
        XCTAssertEqual(screen.text, "okred")
    }

    func testScreenKeepsTheNewestLines() {
        var screen = TerminalScreen(maxLines: 3)
        screen.write("1\n2\n3\n4\n5")
        XCTAssertEqual(screen.lines, ["3", "4", "5"])
    }
}
