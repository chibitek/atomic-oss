import Foundation
import XCTest
@testable import CompanionCore

private final class EndpointRefreshRequestStub: URLProtocol {
    static let lock = NSLock()
    static var responseBody = Data()
    static var capturedRequest: URLRequest?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.capturedRequest = request
        let body = Self.responseBody
        Self.lock.unlock()
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func reset(body: Data) {
        lock.lock()
        responseBody = body
        capturedRequest = nil
        lock.unlock()
    }

    static func captured() -> URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return capturedRequest
    }
}

final class EndpointRefreshTests: XCTestCase {
    private var session: URLSession!

    override func setUp() {
        super.setUp()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [EndpointRefreshRequestStub.self]
        session = URLSession(configuration: configuration)
    }

    override func tearDown() {
        session.invalidateAndCancel()
        session = nil
        super.tearDown()
    }

    func testFetchesTheAuthenticatedEndpointSnapshot() async throws {
        EndpointRefreshRequestStub.reset(body: Self.fullMetadata)
        let client = CompanionClient(
            connection: Connection(name: "Mac", host: "192.168.1.42", port: 8810),
            token: "paired-token",
            session: session
        )

        let metadata = try await client.connectionMetadata()

        XCTAssertEqual(metadata.serverName, "Milind's computer")
        XCTAssertEqual(metadata.endpoints.map(\.kind), [.tailnet, .lan])
        let request = try XCTUnwrap(EndpointRefreshRequestStub.captured())
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/api/companion/endpoints")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
    }

    func testRejectsAReplacementSnapshotWithNoUsableEndpoint() throws {
        let body = Data(#"{"serverName":"Mac","endpoints":[{"url":"http://public.example","kind":"tailnet","priority":0}]}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(CompanionConnectionMetadata.self, from: body))
    }

    func testProtectedConnectionDoesNotDowngradeWhenTailnetIsWithdrawn() throws {
        let tailnet = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810",
            kind: .tailnet,
            priority: 0
        ))
        let lan = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810",
            kind: .lan,
            priority: 200
        ))
        var connection = Connection(
            name: "Mac",
            host: tailnet.host,
            port: tailnet.port,
            activeEndpoint: tailnet,
            endpoints: [tailnet, lan]
        )
        let metadata = try JSONDecoder().decode(
            CompanionConnectionMetadata.self,
            from: Data(#"{"serverName":"Mac","hosts":["192.168.1.42"],"endpoints":[{"url":"http://192.168.1.42:8810","kind":"lan","priority":200}]}"#.utf8)
        )

        connection.reconcile(metadata)

        XCTAssertEqual(connection.activeEndpoint, tailnet)
        XCTAssertEqual(connection.orderedEndpoints.map(\.url), [tailnet.url, lan.url])
        XCTAssertEqual(connection.automaticEndpoints, [tailnet])
    }

    func testExistingLocalPairingLearnsTailnetWithoutRepairing() throws {
        let local = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810",
            kind: .lan,
            priority: 200
        ))
        var connection = Connection(
            name: "Mac",
            host: local.host,
            port: local.port,
            activeEndpoint: local,
            endpoints: [local]
        )
        let metadata = try JSONDecoder().decode(
            CompanionConnectionMetadata.self,
            from: Self.fullMetadata
        )

        connection.reconcile(metadata)

        XCTAssertEqual(connection.activeEndpoint, local, "the live local stream is not switched underneath itself")
        XCTAssertEqual(connection.orderedEndpoints.first?.kind, .tailnet, "the next launch upgrades to the tailnet")

        var liveRotation = CandidateRotation(
            endpoints: [local] + connection.orderedEndpoints.filter { $0.url != local.url }
        )
        XCTAssertEqual(liveRotation.currentEndpoint, local)
        XCTAssertEqual(
            liveRotation.advanceEndpoint(after: URLError(.timedOut))?.kind,
            .tailnet,
            "the current session can upgrade after its explicitly chosen local route fails"
        )
        XCTAssertTrue(liveRotation.endpoints.allSatisfy(\.protectsCredentials))
    }

    func testTailnetInviteFiltersPairResponseAndRefreshToTailnetOnly() throws {
        let routes = try Self.routes()
        var connection = Connection(
            name: "Mac",
            host: routes.tailnet.host,
            port: routes.tailnet.port,
            activeEndpoint: routes.tailnet,
            endpoints: [routes.tailnet]
        )
        connection.establishRoutePolicyFromInvite()

        connection.applyPairingAdvertisement(
            hosts: [routes.tailnet.host, routes.local.host],
            endpoints: [routes.tailnet, routes.local]
        )
        XCTAssertEqual(connection.allowedRouteKinds, [.tailnet])
        XCTAssertEqual(connection.allowedLocalRouteURLs, [])
        XCTAssertEqual(connection.orderedEndpoints.map(\.kind), [.tailnet])
        XCTAssertEqual(connection.hosts, [routes.tailnet.host], "the advertised tailnet legacy host still matches a tailnet-only policy")

        connection.reconcile(try Self.metadata())
        XCTAssertEqual(connection.orderedEndpoints.map(\.kind), [.tailnet])
        XCTAssertEqual(connection.automaticEndpoints.map(\.kind), [.tailnet])
        XCTAssertEqual(connection.hosts, [routes.tailnet.host])
    }

    func testExplicitLocalInviteLearnsTailscaleButNoOtherLANOrigin() throws {
        let routes = try Self.routes()
        var connection = Connection(
            name: "Mac",
            host: routes.local.host,
            port: routes.local.port,
            activeEndpoint: routes.local,
            endpoints: [routes.local, routes.tailnet, routes.otherLocal]
        )
        connection.establishRoutePolicyFromInvite()

        connection.applyPairingAdvertisement(
            hosts: [routes.tailnet.host, routes.local.host],
            endpoints: [routes.tailnet, routes.otherLocal, routes.local]
        )
        let refreshed = try JSONDecoder().decode(
            CompanionConnectionMetadata.self,
            from: Data(#"{"serverName":"Mac","hosts":["192.168.1.99","192.168.1.42","mac.tail1234.ts.net"],"endpoints":[{"url":"http://192.168.1.99:8810","kind":"lan","priority":50},{"url":"http://mac.tail1234.ts.net:8810","kind":"tailnet","priority":100},{"url":"http://192.168.1.42:8810","kind":"lan","priority":200}]}"#.utf8)
        )
        connection.reconcile(refreshed)

        XCTAssertEqual(connection.allowedRouteKinds, [.lan, .tailnet])
        XCTAssertEqual(connection.allowedLocalRouteURLs, [routes.local.url])
        // The exact consented LAN origin leads even though the desktop gives
        // the tailnet a better priority; the tailnet is the protected upgrade.
        XCTAssertEqual(connection.orderedEndpoints.map(\.kind), [.lan, .tailnet])
        XCTAssertEqual(connection.automaticEndpoints.map(\.url), [routes.local.url, routes.tailnet.url])
        XCTAssertEqual(CandidateRotation(endpoints: connection.orderedEndpoints).endpoints.map(\.kind), [.lan, .tailnet])
        XCTAssertFalse(connection.orderedEndpoints.contains { $0.url == routes.otherLocal.url })
        XCTAssertEqual(Set(connection.hosts ?? []), [routes.local.host, routes.tailnet.host])
    }

    func testSavedConnectionWithoutPolicyRetainsLegacyProtectedFailover() throws {
        let data = Data(#"""
        {
          "id":"legacy","name":"Mac","host":"mac.tail1234.ts.net","port":8810,
          "activeEndpoint":{"url":"http://mac.tail1234.ts.net:8810","kind":"tailnet","priority":0},
          "endpoints":[
            {"url":"http://mac.tail1234.ts.net:8810","kind":"tailnet","priority":0},
            {"url":"http://mac.tail5678.ts.net:8810","kind":"tailnet","priority":100}
          ]
        }
        """#.utf8)
        var connection = try JSONDecoder().decode(Connection.self, from: data)
        XCTAssertNil(connection.allowedRouteKinds)
        XCTAssertNil(connection.allowedLocalRouteURLs)

        // Two protected (tailnet) routes in the refresh: both are kept
        // because the sort head is itself protected, unlike a cleartext one.
        let metadata = try JSONDecoder().decode(
            CompanionConnectionMetadata.self,
            from: Data(#"{"serverName":"Mac","hosts":["mac.tail1234.ts.net"],"endpoints":[{"url":"http://mac.tail5678.ts.net:8810","kind":"tailnet","priority":0},{"url":"http://mac.tail1234.ts.net:8810","kind":"tailnet","priority":100}]}"#.utf8)
        )
        connection.reconcile(metadata)

        XCTAssertEqual(connection.automaticEndpoints.map(\.host), ["mac.tail5678.ts.net", "mac.tail1234.ts.net"])
    }

    private static func metadata() throws -> CompanionConnectionMetadata {
        try JSONDecoder().decode(CompanionConnectionMetadata.self, from: fullMetadata)
    }

    private static func routes() throws -> (
        tailnet: CompanionEndpoint,
        local: CompanionEndpoint,
        otherLocal: CompanionEndpoint
    ) {
        (
            try XCTUnwrap(CompanionEndpoint(
                url: "http://mac.tail1234.ts.net:8810", kind: .tailnet, priority: 100
            )),
            try XCTUnwrap(CompanionEndpoint(
                url: "http://192.168.1.42:8810", kind: .lan, priority: 200
            )),
            try XCTUnwrap(CompanionEndpoint(
                url: "http://192.168.1.99:8810", kind: .lan, priority: 150
            ))
        )
    }

    private static let fullMetadata = Data(
        #"{"serverName":"Milind's computer","hosts":["mac.tail1234.ts.net","192.168.1.42"],"endpoints":[{"url":"http://192.168.1.42:8810","kind":"lan","priority":200},{"url":"http://not-a-tailnet.example:8810","kind":"tailnet","priority":50},{"url":"http://mac.tail1234.ts.net:8810","kind":"tailnet","priority":100}]}"#.utf8
    )
}
