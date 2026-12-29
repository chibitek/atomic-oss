// A model failure on a reachable computer must never be shown as "couldn't
// reach this computer" (incident 2026-10-19: an expired provider key on the
// Mac surfaced on the phone as a connection problem). Only genuine transport
// failures are connectivity; the computer's own category decides the rest.
import XCTest
@testable import CompanionCore

private final class TurnErrorStub: URLProtocol {
    static var statusCode = 200
    static var responseBody = Data()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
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
}

final class TurnErrorCategoryTests: XCTestCase {
    private static let providerLine =
        "The AI model had a problem answering. Atomic tried your other accounts; please try again."
    private static let accountLine =
        "Sample Bot could not use alex@example.com: the key expired. Replace it in Settings > AI & accounts."
    private static let exhaustedLine =
        "Every AI account Sample Bot may use was tried or is resting. Check Settings > AI & accounts for Example Co."

    private var session: URLSession!
    private var client: CompanionClient!
    private let tailnet = CompanionEndpoint(url: "http://mac.tail1234.ts.net:8810", kind: .tailnet, priority: 0)!

    override func setUp() {
        super.setUp()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TurnErrorStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Example Co Mac", host: "127.0.0.1", port: 8810),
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

    private func sendFailure(status: Int, body: String) async -> Error? {
        TurnErrorStub.statusCode = status
        TurnErrorStub.responseBody = Data(body.utf8)
        do {
            _ = try await client.send(text: "hello", toBot: "sample-bot")
            return nil
        } catch {
            return error
        }
    }

    private func unwrapped(_ error: Error?) throws -> Error {
        try XCTUnwrap(error, "the send should have failed")
    }

    private func isReachabilityWording(_ text: String) -> Bool {
        let reachability: [ComputerConnectionProblem] = [
            .phoneAccessOffOrAsleep, .computerUnreachableOnTailnet, .phoneTailscaleOff,
            .tailscaleNameNotFound, .localNameNotFound, .offline,
        ]
        return reachability.contains { $0.message == text }
            || text.contains("Couldn\u{2019}t reach this computer")
            || text.contains("temporarily unavailable")
    }

    // MARK: - HTTP errors from a reachable computer

    func testUncategorizedTurnErrorFromTheComputerIsNotConnectivity() async throws {
        let error = try unwrapped(await sendFailure(status: 500, body: #"{"error":"Internal error"}"#))
        XCTAssertFalse(ConnectionAdvice.isConnectivityFailure(error))
        XCTAssertFalse(ConnectionAdvice.shouldTryAnotherRoute(after: error))
        let problem = ComputerConnectionProblem.classify(error, route: tailnet, phoneTailnet: .connected)
        XCTAssertEqual(problem, .other("Internal error"))
        XCTAssertFalse(isReachabilityWording(problem.message))
    }

    func testGatewayStatusCarryingAtomicsMessageIsNotReadAsPhoneAccessOff() async throws {
        // The harness answers some provider failures with 502 and its own words.
        let error = try unwrapped(await sendFailure(status: 502, body: #"{"error":"This API key has expired"}"#))
        XCTAssertFalse(ConnectionAdvice.isConnectivityFailure(error))
        let problem = ComputerConnectionProblem.classify(error, route: tailnet, phoneTailnet: .connected)
        XCTAssertEqual(problem, .other("This API key has expired"))
        XCTAssertFalse(isReachabilityWording(problem.message))
    }

    func testProviderCategoryOnAnHTTPErrorShowsTheDesktopsWording() async throws {
        let error = try unwrapped(await sendFailure(
            status: 502,
            body: #"{"error":"Internal error","category":"provider"}"#
        ))
        let reported = try XCTUnwrap(error as? ComputerReportedError)
        XCTAssertEqual(reported.category, .provider)
        XCTAssertEqual(error.localizedDescription, Self.providerLine)
        XCTAssertFalse(ConnectionAdvice.isConnectivityFailure(error))
        XCTAssertFalse(ConnectionAdvice.shouldTryAnotherRoute(after: error))
        XCTAssertEqual(
            ComputerConnectionProblem.classify(error, route: tailnet, phoneTailnet: .connected),
            .other(Self.providerLine)
        )
    }

    func testProviderUnauthorizedIsNeitherUnpairingNorConnectivity() async throws {
        // A provider's 401 (signed out of ChatGPT) is not this phone's pairing.
        let error = try unwrapped(await sendFailure(
            status: 401,
            body: #"{"error":"\#(Self.accountLine)","category":"account"}"#
        ))
        XCTAssertNil(error as? APIError, "a categorized error must not reach the unpair path")
        XCTAssertEqual(error.localizedDescription, Self.accountLine)
        XCTAssertNotEqual(
            ComputerConnectionProblem.classify(error, route: tailnet, phoneTailnet: .connected),
            .needsPairing
        )
    }

    func testAccountAndExhaustedCategoriesShowTheServerTextAsIs() async throws {
        let account = try unwrapped(await sendFailure(
            status: 409,
            body: #"{"error":"\#(Self.accountLine)","code":"x","category":"account"}"#
        ))
        XCTAssertEqual(account.localizedDescription, Self.accountLine)
        let exhausted = try unwrapped(await sendFailure(
            status: 503,
            body: #"{"error":"\#(Self.exhaustedLine)","category":"failover_exhausted"}"#
        ))
        XCTAssertEqual(exhausted.localizedDescription, Self.exhaustedLine)
        XCTAssertFalse(ConnectionAdvice.isConnectivityFailure(exhausted))
    }

    func testConnectivityCategoryKeepsTheReachabilityDiagnosis() async throws {
        let error = try unwrapped(await sendFailure(
            status: 504,
            body: #"{"error":"Atomic did not respond","category":"connectivity"}"#
        ))
        XCTAssertTrue(ConnectionAdvice.isConnectivityFailure(error))
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherRoute(after: error))
        XCTAssertEqual(
            ComputerConnectionProblem.classify(error, route: tailnet, phoneTailnet: .connected),
            .computerUnreachableOnTailnet
        )
    }

    func testUnknownCategoryDegradesToTheComputersMessage() async throws {
        let error = try unwrapped(await sendFailure(
            status: 500,
            body: #"{"error":"Something new","category":"from_the_future"}"#
        ))
        XCTAssertEqual(error.localizedDescription, "Something new")
        XCTAssertFalse(ConnectionAdvice.isConnectivityFailure(error))
    }

    // MARK: - Genuine transport failures stay connectivity

    func testURLErrorsStillMapToTheReachabilityMessage() {
        for code in [URLError.Code.timedOut, .cannotConnectToHost, .networkConnectionLost] {
            let error = URLError(code)
            XCTAssertTrue(ConnectionAdvice.isConnectivityFailure(error))
            XCTAssertEqual(
                ComputerConnectionProblem.classify(error, route: nil).message,
                "Atomic\u{2019}s Phone access looks off, or the computer is asleep."
            )
        }
        XCTAssertTrue(ConnectionAdvice.isConnectivityFailure(URLError(.cannotFindHost)))
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.cannotFindHost), route: tailnet, phoneTailnet: .connected),
            .tailscaleNameNotFound
        )
        XCTAssertTrue(ConnectionAdvice.isConnectivityFailure(URLError(.secureConnectionFailed)))
        XCTAssertEqual(ComputerConnectionProblem.classify(URLError(.notConnectedToInternet), route: nil), .offline)
    }

    func testABareGatewayStatusIsStillARouteFailure() {
        let error = APIError.status(code: 502, message: nil)
        XCTAssertTrue(ConnectionAdvice.isConnectivityFailure(error))
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherRoute(after: error))
        XCTAssertEqual(ComputerConnectionProblem.classify(error, route: nil), .phoneAccessOffOrAsleep)
    }

    // MARK: - Thread error lines

    private func decodeMessage(_ json: String) throws -> Message {
        try JSONDecoder().decode(Message.self, from: Data(json.utf8))
    }

    func testTheRetiredToolOperationsLineIsLeftOutOfAChat() throws {
        let old = "One or more tool operations failed or were denied. See the tool results"
        func line(_ name: String) throws -> Message {
            try decodeMessage(#"{"id":"m1","role":"bot","kind":"activity","at":1,"tool":{"name":"\#(name)","ok":false}}"#)
        }
        XCTAssertTrue(try line("error: \(old)").isRetiredFailure)
        XCTAssertTrue(try line("error: One or more tool operations were denied. See").isRetiredFailure)
        XCTAssertTrue(try line(#"Incident: Scout's run failed: \""# + old).isRetiredFailure)
        XCTAssertFalse(try line("error: Internal error").isRetiredFailure)
        XCTAssertFalse(try line("grep '\(old)'").isRetiredFailure)

        var state = CompanionState()
        state.merge(ThreadPage(messages: [
            try decodeMessage(#"{"id":"a","role":"bot","kind":"text","text":"Done","at":1}"#),
            try decodeMessage(#"{"id":"b","parentId":"a","role":"bot","kind":"activity","at":2,"tool":{"name":"error: \#(old)","ok":false}}"#),
            try decodeMessage(#"{"id":"c","parentId":"b","role":"user","kind":"text","text":"Thanks","at":3}"#),
        ], activeLeafId: "c"), intoThread: "thread")
        XCTAssertEqual(state.visibleTranscript(forThread: "thread").map(\.id), ["a", "c"])
    }

    func testTurnErrorLineWithoutCategoryShowsTheComputersTextUnchanged() throws {
        let message = try decodeMessage(#"""
        {"id":"m1","role":"bot","kind":"activity","at":1,
         "tool":{"name":"error: Internal error","ok":false}}
        """#)
        XCTAssertNil(message.turnErrorCategory)
        let shown = try XCTUnwrap(message.tool).displayName
        XCTAssertEqual(shown, "error: Internal error")
        XCTAssertFalse(isReachabilityWording(shown))
    }

    func testEachCategoryOnAThreadErrorLineMapsToItsMessage() throws {
        let cases: [(String, String, TurnErrorCategory, String)] = [
            ("provider", "error: This API key has expired", .provider, Self.providerLine),
            ("account", "error: \(Self.accountLine)", .account, Self.accountLine),
            ("failover_exhausted", "error: \(Self.exhaustedLine)", .failoverExhausted, Self.exhaustedLine),
            ("connectivity", "error: Sample Bot's computer could not be reached", .connectivity,
             "error: Sample Bot's computer could not be reached"),
        ]
        for (wire, name, category, expected) in cases {
            let payload: [String: Any] = [
                "id": "m-\(wire)", "role": "bot", "kind": "activity", "at": 1,
                "tool": ["name": name, "ok": false, "errorCategory": wire],
            ]
            let message = try JSONDecoder().decode(
                Message.self,
                from: JSONSerialization.data(withJSONObject: payload)
            )
            XCTAssertEqual(message.turnErrorCategory, category, wire)
            XCTAssertEqual(message.tool?.displayName, expected, wire)
        }
    }

    func testCategoryOnTheMessageItselfIsAlsoRead() throws {
        let message = try decodeMessage(#"""
        {"id":"m2","role":"bot","kind":"activity","at":1,"errorCategory":"provider",
         "tool":{"name":"error: Internal error","ok":false}}
        """#)
        XCTAssertEqual(message.turnErrorCategory, .provider)
    }

    func testUnknownCategoryOnAMessageStillDecodes() throws {
        let message = try decodeMessage(#"""
        {"id":"m3","role":"bot","kind":"activity","at":1,
         "tool":{"name":"error: Internal error","ok":false,"errorCategory":"from_the_future"}}
        """#)
        XCTAssertNil(message.turnErrorCategory)
        XCTAssertEqual(message.tool?.displayName, "error: Internal error")
    }

    func testASuccessfulChipIgnoresAnyCategory() throws {
        let message = try decodeMessage(#"""
        {"id":"m4","role":"bot","kind":"activity","at":1,
         "tool":{"name":"Read README.md","ok":true,"errorCategory":"provider"}}
        """#)
        XCTAssertNil(message.turnErrorCategory)
        XCTAssertEqual(message.tool?.displayName, "Read README.md")
    }
}
