import Foundation
import XCTest
@testable import CompanionCore

private final class MarketplaceRequestStub: URLProtocol {
    static var requests: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"featured":[],"claude":[{"id":"slack","name":"Slack","description":"Messages","aliases":[]}],"claudeEnabled":true,"servers":[{"name":"example","enabled":false}]}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class RemoteMarketplaceTests: XCTestCase {
    func testRemoteSettingsUseOnlyNarrowPairedRoutes() async throws {
        MarketplaceRequestStub.requests = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MarketplaceRequestStub.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let client = CompanionClient(connection: Connection(name: "Computer", host: "127.0.0.1", port: 8810), token: "paired-test-token", session: session)
        let result = try await client.remoteMarketplace()
        XCTAssertTrue(result.claudeEnabled)
        XCTAssertTrue(result.claude[0].matches("slack"))
        XCTAssertFalse(result.servers[0].enabled)
        _ = try await client.remoteMarketplace(.claude(enabled: true))
        _ = try await client.remoteMarketplace(.server(name: "example", enabled: false))
        XCTAssertEqual(MarketplaceRequestStub.requests.map { $0.url!.path }, ["/api/marketplace/catalog", "/api/marketplace/preferences", "/api/marketplace/servers/example"])
        XCTAssertEqual(MarketplaceRequestStub.requests.map(\.httpMethod), ["GET", "PATCH", "PATCH"])
        do {
            _ = try await client.remoteMarketplace(.server(name: "../config", enabled: true))
            XCTFail("A connection name must not escape its route")
        } catch { XCTAssertEqual(MarketplaceRequestStub.requests.count, 3) }
    }
}
