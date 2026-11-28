import Foundation
import XCTest
@testable import CompanionCore

private final class PawRequestStub: URLProtocol {
    static var responseBody = Data()
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = request.httpBody ?? Self.read(request.httpBodyStream)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func read(_ stream: InputStream?) -> Data? {
        guard let stream else { return nil }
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

private let statusJSON = #"{"enabled":true,"root":"/Users/e/PAW","exists":true,"organization":"Chibitek","interviewed":true,"departments":[{"id":"eng","name":"Engineering","joined":true},{"id":"ops","name":"Operations","joined":false}],"layers":{"org":4,"departments":2,"me":7},"lastSync":{"at":1000000,"ok":true,"message":"","source":"git"},"syncSource":"git","stale":1,"pendingChanges":2,"filedChanges":3,"aboutMe":"I run engineering.","changes":[]}"#

final class PawTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        PawRequestStub.responseBody = Data()
        PawRequestStub.capturedRequest = nil
        PawRequestStub.capturedBody = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PawRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(connection: Connection(name: "Test", host: "127.0.0.1", port: 8810), token: "paired-token", session: session)
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testReadsTheComputersPawStatus() async throws {
        PawRequestStub.responseBody = Data(statusJSON.utf8)
        let status = try await client.paw()
        XCTAssertEqual(PawRequestStub.capturedRequest?.url?.path, "/api/paw")
        XCTAssertEqual(PawRequestStub.capturedRequest?.httpMethod, "GET")
        XCTAssertEqual(status.organization, "Chibitek")
        XCTAssertEqual(status.aboutMe, "I run engineering.")
        XCTAssertEqual(status.departments.filter(\.joined).map(\.name), ["Engineering"])
    }

    func testStatusLinesMatchTheDesktop() throws {
        let status = try JSONDecoder().decode(PawStatus.self, from: Data(statusJSON.utf8))
        let lines = PawStatusLines.lines(status, now: Date(timeIntervalSince1970: (1_000_000 + 5 * 60_000) / 1_000))
        XCTAssertEqual(lines.map(\.label), ["Location", "Organization", "Your department", "Files", "Last synced", "To review", "Change requests"])
        XCTAssertEqual(lines[3].value, "4 company, 2 department, 7 yours")
        XCTAssertEqual(lines[4].value, "5 min ago")
        XCTAssertEqual(lines[6].value, "2 waiting to send, 3 sent to Mochii")
    }

    func testAnOlderComputerStillLoads() throws {
        let status = try JSONDecoder().decode(PawStatus.self, from: Data("{}".utf8))
        XCTAssertFalse(status.exists)
        XCTAssertEqual(PawStatusLines.lines(status).map(\.value).last, "Not synced yet")
    }

    func testSavesAboutMe() async throws {
        PawRequestStub.responseBody = Data(statusJSON.utf8)
        _ = try await client.setPawAboutMe("New text")
        XCTAssertEqual(PawRequestStub.capturedRequest?.httpMethod, "PUT")
        XCTAssertEqual(PawRequestStub.capturedRequest?.url?.path, "/api/paw/about-me")
        let body = try JSONSerialization.jsonObject(with: PawRequestStub.capturedBody ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["text"] as? String, "New text")
    }

    func testSuggestsAChangeWithoutWritingTheFile() async throws {
        PawRequestStub.responseBody = Data(#"{"ok":true,"status":\#(statusJSON)}"#.utf8)
        let status = try await client.suggestPawChange(path: "org/company.md", why: "Out of date", text: "We moved.")
        XCTAssertEqual(PawRequestStub.capturedRequest?.httpMethod, "POST")
        XCTAssertEqual(PawRequestStub.capturedRequest?.url?.path, "/api/paw/suggestions")
        let body = try JSONSerialization.jsonObject(with: PawRequestStub.capturedBody ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["path"] as? String, "org/company.md")
        XCTAssertEqual(status?.pendingChanges, 2)
    }

    func testListsSuggestableFilesAndSyncs() async throws {
        PawRequestStub.responseBody = Data(#"{"files":[{"path":"org/company.md","layer":"org","name":"company"}]}"#.utf8)
        let files = try await client.pawSuggestable()
        XCTAssertEqual(files.map(\.path), ["org/company.md"])
        PawRequestStub.responseBody = Data(#"{"result":{"ok":true},"status":\#(statusJSON)}"#.utf8)
        let synced = try await client.syncPaw()
        XCTAssertEqual(PawRequestStub.capturedRequest?.url?.path, "/api/paw/sync")
        XCTAssertEqual(synced.root, "/Users/e/PAW")
    }

    func testReadsTheDefaultMcpServers() async throws {
        PawRequestStub.responseBody = Data(#"{"servers":[{"name":"mochii","label":"Mochii","url":"https://mochii-mcp.example.invalid/api/mcp","configured":true,"enabled":true},{"name":"nexus","label":"Nexus","url":"https://api.nexus.example.invalid/mcp","configured":true,"enabled":true,"unavailable":"Being set up"}]}"#.utf8)
        let servers = try await client.mcpDefaults()
        XCTAssertEqual(PawRequestStub.capturedRequest?.url?.path, "/api/mcp/defaults")
        XCTAssertEqual(servers.map(\.name), ChibitekMcpDefaults.all.map(\.name))
        XCTAssertEqual(servers.last?.unavailable, "Being set up")
    }
}

final class FrontierModelDefaultsTests: XCTestCase {
    private func instance(_ driverKind: String, available: Bool = true, authenticated: Bool? = true) -> Instance {
        Instance(instanceId: driverKind, driverKind: driverKind, displayName: nil,
                 snapshot: ProviderSnapshot(state: available ? "available" : "unavailable", authenticated: authenticated),
                 models: ModelCatalog(default: "", options: []))
    }

    func testTheClaudeBotStartsOnTheTopOpusAtMedium() {
        let claude = FrontierModelDefaults.forProvider("claude")
        XCTAssertEqual(claude?.model, "claude-opus-5-5")
        XCTAssertEqual(claude?.effort, "medium")
        XCTAssertEqual(FrontierModelDefaults.defaultEffort, "medium")
    }

    func testEveryEntryCitesHttpsSources() {
        for entry in FrontierModelDefaults.all {
            XCTAssertFalse(entry.sources.isEmpty, entry.provider)
            XCTAssertFalse(entry.ios.sources.isEmpty, entry.provider)
            XCTAssertTrue((entry.sources + entry.ios.sources).allSatisfy { $0.hasPrefix("https://") }, entry.provider)
        }
    }

    func testReportsWhichSubscriptionsAreSignedInOnTheComputer() {
        let rows = FrontierModelsReport.rows(instances: [instance("claudeAgent"), instance("grokAgent", authenticated: false), instance("codex", available: false)])
        XCTAssertEqual(rows.first { $0.provider == "claude" }?.signedIn, true)
        XCTAssertEqual(rows.first { $0.provider == "grok" }?.signedIn, false)
        XCTAssertEqual(rows.first { $0.provider == "chatgpt" }?.signedIn, false)
        XCTAssertNil(rows.first { $0.provider == "qwen" }?.model)
    }

    func testDefaultMcpServersAreMochiiAndNexus() {
        XCTAssertEqual(ChibitekMcpDefaults.all.map(\.label), ["Mochii", "Nexus"])
    }
}
