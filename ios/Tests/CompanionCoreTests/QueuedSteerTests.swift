// Steer for held messages, as the harness speaks it: POST to the queue
// entry's /steer route with the thread pinned, `steered: true` spends the
// rows, `queued: true` means the engine could not take words mid-turn, and
// the drained 404 means there is nothing left to steer.
import XCTest
@testable import CompanionCore

private final class QueuedSteerStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var bodies: [Data?] = []
    static var statusCode = 200
    static var responseBody = Data("{\"ok\":true}".utf8)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requests.append(request)
        Self.bodies.append(Self.readBody(from: request))
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: Self.statusCode,
            httpVersion: "HTTP/1.1",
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

final class QueuedSteerTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        QueuedSteerStub.requests = []
        QueuedSteerStub.bodies = []
        QueuedSteerStub.statusCode = 200
        QueuedSteerStub.responseBody = Data("{\"ok\":true}".utf8)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [QueuedSteerStub.self]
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

    func testBotSteerPostsToTheQueueSteerRouteWithTheThreadPinned() async throws {
        QueuedSteerStub.responseBody = Data(#"{"ok":true,"steered":true,"threadId":"thread-9","queueIds":["q1","q2"]}"#.utf8)
        let outcome = try await client.steerQueued(queueId: "q1", to: .bot(id: "bot-1", threadId: "thread-9"))

        XCTAssertEqual(outcome, .steered(queueIds: ["q1", "q2"]))
        let request = try XCTUnwrap(QueuedSteerStub.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/bots/bot-1/queue/q1/steer")
        let body = try XCTUnwrap(QueuedSteerStub.bodies.first ?? nil)
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json["threadId"], "thread-9")
    }

    func testRoomSteerUsesTheGroupRoute() async throws {
        QueuedSteerStub.responseBody = Data(#"{"ok":true,"steered":true,"threadId":"t","queueIds":["q1"]}"#.utf8)
        let outcome = try await client.steerQueued(queueId: "q1", to: .room(id: "room-1", threadId: "t"))

        XCTAssertEqual(outcome, .steered(queueIds: ["q1"]))
        XCTAssertEqual(QueuedSteerStub.requests.first?.url?.path, "/api/groups/room-1/queue/q1/steer")
    }

    func testAnEngineThatCannotSteerKeepsTheQueue() async throws {
        QueuedSteerStub.responseBody = Data(#"{"ok":true,"queued":true,"threadId":"thread-9"}"#.utf8)
        let outcome = try await client.steerQueued(queueId: "q1", to: .bot(id: "bot-1", threadId: "thread-9"))
        XCTAssertEqual(outcome, .refused)
    }

    func testADrainedEntryIsGone() async throws {
        QueuedSteerStub.statusCode = 404
        QueuedSteerStub.responseBody = Data(#"{"error":"no such queued message"}"#.utf8)
        let outcome = try await client.steerQueued(queueId: "q1", to: .bot(id: "bot-1", threadId: "thread-9"))
        XCTAssertEqual(outcome, .gone)
    }

    func testRoomInterruptPinsTheThread() async throws {
        try await client.interrupt(roomId: "room-1", threadId: "t")
        let request = try XCTUnwrap(QueuedSteerStub.requests.first)
        XCTAssertEqual(request.url?.path, "/api/groups/room-1/interrupt")
        let body = try XCTUnwrap(QueuedSteerStub.bodies.first ?? nil)
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json["threadId"], "t")
    }

    func testBadIdsNeverReachTheNetwork() async {
        do {
            _ = try await client.steerQueued(queueId: "../x", to: .bot(id: "bot-1", threadId: "t"))
            XCTFail("a path-breaking id must be refused")
        } catch {}
        XCTAssertTrue(QueuedSteerStub.requests.isEmpty)
    }

    // MARK: - Labels and gate

    func testCountsStopAtTenPlus() {
        XCTAssertEqual(QueuedSummary.label(count: 1), "1 queued")
        XCTAssertEqual(QueuedSummary.label(count: 10), "10 queued")
        XCTAssertEqual(QueuedSummary.label(count: 11), "10+ queued")
        XCTAssertEqual(QueuedSummary.label(count: 804), "10+ queued")
    }

    func testSteerGateMatchesTheDesktop() {
        XCTAssertTrue(QueuedSummary.canSteer(busy: true, phoneWorkspace: false, approvalPending: false, count: 2))
        XCTAssertFalse(QueuedSummary.canSteer(busy: false, phoneWorkspace: false, approvalPending: false, count: 2))
        XCTAssertFalse(QueuedSummary.canSteer(busy: true, phoneWorkspace: true, approvalPending: false, count: 2))
        XCTAssertFalse(QueuedSummary.canSteer(busy: true, phoneWorkspace: false, approvalPending: true, count: 2))
        XCTAssertFalse(QueuedSummary.canSteer(busy: true, phoneWorkspace: false, approvalPending: false, count: 0))
    }

    func testSteerTitles() {
        XCTAssertEqual(QueuedSummary.steerTitle(count: 3, steersAll: true), "Steer all")
        XCTAssertEqual(QueuedSummary.steerTitle(count: 1, steersAll: true), "Steer now")
        XCTAssertEqual(QueuedSummary.steerTitle(count: 3, steersAll: false), "Steer next")
    }

    // MARK: - Wire fields the gate reads

    func testARoomThatIsWorkingWithoutABusySpeakerIsBusy() throws {
        let json = #"{"id":"r","threadId":"t","name":"Room","memberIds":[],"defaultResponder":{"kind":"auto"},"bulletin":"","unread":false,"createdAt":0,"working":true}"#
        let room = try JSONDecoder().decode(Room.self, from: Data(json.utf8))
        XCTAssertEqual(room.working, true)
        XCTAssertTrue(Chat.room(room).busy)
    }

    func testInstanceQueueingCapabilityDecodes() throws {
        let caps = try JSONDecoder().decode(InstanceCapabilities.self, from: Data(#"{"queueing":true,"effortLevels":["low"]}"#.utf8))
        XCTAssertEqual(caps.queueing, true)
        let older = try JSONDecoder().decode(InstanceCapabilities.self, from: Data(#"{}"#.utf8))
        XCTAssertNil(older.queueing)
    }
}
