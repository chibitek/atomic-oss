import Foundation
import XCTest
@testable import CompanionCore

private final class ThreadRepoStub: URLProtocol {
    static var status = 200
    static var responseBody = Data()
    static var captured: [(URLRequest, Data?)] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody
        if body == nil, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var data = Data(); var buffer = [UInt8](repeating: 0, count: 1_024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            body = data
        }
        Self.captured.append((request, body))
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// The phone's side of linking repos from a conversation: the narrow routes
/// in `server/routes/repos.ts`, with the bodies they expect.
final class ThreadRepoClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        ThreadRepoStub.status = 200
        ThreadRepoStub.responseBody = Data("{}".utf8)
        ThreadRepoStub.captured = []
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ThreadRepoStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810), token: "paired-token", session: session)
    }

    override func tearDown() {
        session.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    private func json(_ data: Data?) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(data)) as? [String: Any])
    }

    func testLinksAFolderAndSetsTheThreadListThroughTheThreadRoutes() async throws {
        try await client.linkThreadRepo(threadId: "thread-1", path: "/Users/me/repos/atomic")
        try await client.setThreadRepos(threadId: "thread-1", repoIds: ["r1", "r2"])

        XCTAssertEqual(ThreadRepoStub.captured.map { $0.0.httpMethod }, ["POST", "PATCH"])
        XCTAssertEqual(ThreadRepoStub.captured.map { $0.0.url?.path }, ["/api/repos/threads/thread-1/link", "/api/repos/threads/thread-1"])
        XCTAssertEqual(try json(ThreadRepoStub.captured[0].1)["path"] as? String, "/Users/me/repos/atomic")
        XCTAssertEqual(try json(ThreadRepoStub.captured[1].1)["repoIds"] as? [String], ["r1", "r2"])
        XCTAssertEqual(ThreadRepoStub.captured[0].0.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
    }

    func testRefusesAThreadIdThatCouldEscapeTheRoute() async {
        do {
            try await client.setThreadRepos(threadId: "../worktrees", repoIds: [])
            XCTFail("expected a refusal")
        } catch {
            XCTAssertTrue(ThreadRepoStub.captured.isEmpty)
        }
    }

    func testStartsACloneForTheThreadAndReadsTheJobBack() async throws {
        ThreadRepoStub.status = 202
        ThreadRepoStub.responseBody = Data(#"{"job":{"nameWithOwner":"chibitek/atomic","state":"cloning","startedAt":1,"threadId":"thread-1"}}"#.utf8)

        let job = try await client.cloneGitHubRepo(nameWithOwner: "chibitek/atomic", threadId: "thread-1")

        XCTAssertEqual(job.state, "cloning")
        XCTAssertEqual(ThreadRepoStub.captured.first?.0.url?.path, "/api/repos/github/clone")
        let body = try json(ThreadRepoStub.captured.first?.1)
        XCTAssertEqual(body["nameWithOwner"] as? String, "chibitek/atomic")
        XCTAssertEqual(body["threadId"] as? String, "thread-1")
    }

    func testReadsTheGitHubListingWithItsSignedOutErrorAndSkipsBrokenRows() async throws {
        ThreadRepoStub.responseBody = Data(#"{"repos":[{"nameWithOwner":"chibitek/atomic","description":null,"private":true,"repoId":"r1"},{"broken":true}],"clones":[{"nameWithOwner":"chibitek/mochii","state":"failed","startedAt":1,"error":"not found"}]}"#.utf8)
        let listing = try await client.githubRepos()
        XCTAssertEqual(listing.repos.map(\.nameWithOwner), ["chibitek/atomic"])
        XCTAssertEqual(listing.repos.first?.repoId, "r1")
        XCTAssertEqual(listing.clones.first?.error, "not found")
        XCTAssertNil(listing.error)

        ThreadRepoStub.responseBody = Data(#"{"error":"GitHub CLI is not signed in","clones":[]}"#.utf8)
        let signedOut = try await client.githubRepos()
        XCTAssertEqual(signedOut.error, "GitHub CLI is not signed in")
        XCTAssertTrue(signedOut.repos.isEmpty)
    }
}
