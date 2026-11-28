import Foundation
import XCTest
@testable import CompanionCore

final class FailoverTests: XCTestCase {
    // MARK: - CandidateRotation

    func testWalksProtectedCandidatesInOrderAndWraps() throws {
        let tailnet = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810", kind: .tailnet, priority: 0
        ))
        let lan = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810", kind: .lan, priority: 100
        ))
        var rotation = CandidateRotation(endpoints: [tailnet, lan])
        XCTAssertEqual(rotation.currentEndpoint, tailnet)
        // Cleartext is pruned from an automatic rotation whose head is protected.
        XCTAssertEqual(rotation.advanceEndpoint(), tailnet)
    }

    func testExplicitLocalRouteCanUpgradeButNeverDowngradeAgain() throws {
        let local = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810", kind: .lan, priority: 0
        ))
        let tailnet = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810", kind: .tailnet, priority: 100
        ))
        let bonjour = try XCTUnwrap(CompanionEndpoint(
            url: "http://openmausbot-aa.local:8810", kind: .bonjour, priority: 200
        ))
        var rotation = CandidateRotation(endpoints: [local, tailnet, bonjour])

        XCTAssertEqual(rotation.endpoints, [local, tailnet], "an unchosen local route is never automatic")
        XCTAssertEqual(rotation.advanceEndpoint(), tailnet)
        XCTAssertEqual(rotation.endpoints, [tailnet], "upgrading prunes the explicit cleartext route")
        XCTAssertEqual(rotation.advanceEndpoint(), tailnet)
    }

    func testProtectedLegacyHostDoesNotRetainLANFallbacks() {
        let rotation = CandidateRotation(hosts: ["mac.tail1234.ts.net", "192.168.1.42"])
        XCTAssertEqual(rotation.promoted(), ["mac.tail1234.ts.net"])
    }

    func testSurvivesAnEmptyCandidateList() {
        // A real connection never produces one, but the type must not trap.
        var rotation = CandidateRotation(hosts: [])
        XCTAssertEqual(rotation.current, "")
        XCTAssertEqual(rotation.advance(), "")
        XCTAssertEqual(rotation.promoted(), [])
    }

    // MARK: - Which failures move the dial

    func testRotatesOnAddressFailuresAndNothingElse() {
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.cannotFindHost)) // -1003
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.cannotConnectToHost)) // -1004
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.timedOut)) // -1001
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.secureConnectionFailed)) // -1200
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.serverCertificateHasBadDate)) // -1201
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.serverCertificateUntrusted)) // -1202
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.serverCertificateHasUnknownRoot)) // -1203
        XCTAssertTrue(ConnectionAdvice.shouldTryAnotherHost(.serverCertificateNotYetValid)) // -1204

        // Offline fails on every address, and cancellation is deliberate.
        XCTAssertFalse(ConnectionAdvice.shouldTryAnotherHost(.notConnectedToInternet)) // -1009
        XCTAssertFalse(ConnectionAdvice.shouldTryAnotherHost(.cancelled))
        XCTAssertFalse(ConnectionAdvice.shouldTryAnotherHost(.networkConnectionLost))
    }

    func testRotatesPastTunnelGatewayFailuresButNotApplicationErrors() {
        for code in [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530] {
            XCTAssertTrue(ConnectionAdvice.shouldTryAnotherRoute(
                after: APIError.status(code: code, message: nil)
            ), "expected HTTP \(code) to move to another route")
        }
        for code in [400, 401, 403, 404, 409, 500, 501] {
            XCTAssertFalse(ConnectionAdvice.shouldTryAnotherRoute(
                after: APIError.status(code: code, message: nil)
            ), "expected HTTP \(code) to stay on the current route")
        }
    }

    func testTunnelGatewayFailureNeverAdvancesFromTailnetToLAN() throws {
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
        var rotation = CandidateRotation(endpoints: [tailnet, lan])

        let next = rotation.advanceEndpoint(
            after: APIError.status(code: 502, message: nil)
        )

        XCTAssertNil(next)
        XCTAssertEqual(rotation.currentEndpoint, tailnet)
        XCTAssertEqual(rotation.endpoints, [tailnet])
    }

    func testAuthenticationFailureDoesNotAdvanceTheRoute() throws {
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
        var rotation = CandidateRotation(endpoints: [tailnet, lan])

        XCTAssertNil(rotation.advanceEndpoint(
            after: APIError.status(code: 401, message: nil)
        ))
        XCTAssertEqual(rotation.currentEndpoint, tailnet)
    }

    // MARK: - The advice strings

    func testUnresolvedTailnetNamePointsAtTailscaleDNS() {
        let message = ConnectionAdvice.message(for: .cannotFindHost, host: "mac.tail1234.ts.net", port: 8810)
        XCTAssertTrue(message.hasPrefix(ComputerConnectionProblem.tailscaleNameNotFound.message))
        XCTAssertTrue(message.contains("Use Tailscale DNS"))
        XCTAssertTrue(message.contains("retrying automatically"))
    }

    func testUnresolvedLocalNameDoesNotBlameTailscale() {
        let message = ConnectionAdvice.message(for: .cannotFindHost, host: "openmausbot-aa.local", port: 8810)
        XCTAssertTrue(message.hasPrefix(ComputerConnectionProblem.localNameNotFound.message))
    }

    func testRefusedOrSilentComputerPointsAtPhoneAccessOrSleep() {
        for code in [URLError.Code.cannotConnectToHost, .timedOut] {
            let message = ConnectionAdvice.message(for: code, host: "192.168.1.42", port: 8810)
            XCTAssertTrue(message.hasPrefix("Atomic\u{2019}s Phone access looks off, or the computer is asleep."))
        }
    }

    func testOfflineSaysOffline() {
        XCTAssertTrue(ConnectionAdvice.message(for: .notConnectedToInternet, host: "x", port: 8810)
            .contains("Your iPhone is offline."))
    }

    func testUnauthorizedAsksForANewPairing() {
        let problem = ComputerConnectionProblem.classify(APIError.status(code: 401, message: nil), route: nil)
        XCTAssertEqual(problem, .needsPairing)
        XCTAssertTrue(problem.requiresPairing)
    }

    func testTransportPolicyRefusalNamesTheTailscaleName() {
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.appTransportSecurityRequiresSecureConnection), route: nil),
            .addressNotAllowed
        )
    }

    func testLinkStatusNamesTheActiveRoute() {
        XCTAssertEqual(ComputerLinkStatus.connected(.tailnet).summary, "Connected \u{00B7} Tailscale")
        XCTAssertEqual(ComputerLinkStatus.connected(.lan).summary, "Connected \u{00B7} Home/office network")
        XCTAssertEqual(ComputerLinkStatus.connected(.bonjour).summary, "Connected \u{00B7} Home/office network")
        XCTAssertEqual(ComputerLinkStatus.connecting.summary, "Connecting\u{2026}")
    }

    func testAdviceNamesTheCandidateBeingTriedNext() {
        let message = ConnectionAdvice.message(
            for: .cannotFindHost,
            host: "mac.tail1234.ts.net",
            port: 8810,
            tryingNext: "192.168.1.42"
        )
        XCTAssertTrue(message.contains("Trying 192.168.1.42 next."))
    }

    func testGatewayAdviceNamesTheFallbackRoute() {
        let message = ConnectionAdvice.message(
            forGatewayStatus: 502,
            host: "http://mac.tail1234.ts.net:8810",
            tryingNext: "192.168.1.42"
        )
        XCTAssertTrue(message.contains("HTTP 502"))
        XCTAssertTrue(message.contains("Trying 192.168.1.42 next."))
    }

    // MARK: - Connection candidate helpers

    func testOrderedHostsLeadsWithTheStoredHostAndDeduplicates() {
        let connection = Connection(
            name: "Mac",
            host: "192.168.1.42",
            port: 8810,
            hosts: ["mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"]
        )
        XCTAssertEqual(connection.orderedHosts, ["192.168.1.42", "mac.tail1234.ts.net", "openmausbot-aa.local"])
    }

    func testOrderedHostsFallsBackToTheSingleStoredHost() {
        // A connection saved before fallbacks existed still dials.
        let connection = Connection(name: "Mac", host: "mac.tail1234.ts.net", port: 8810)
        XCTAssertEqual(connection.orderedHosts, ["mac.tail1234.ts.net"])
    }

    func testDialingSwapsTheHostWithoutTouchingTheStoredOrder() {
        let connection = Connection(
            name: "Mac",
            host: "mac.tail1234.ts.net",
            port: 8810,
            hosts: ["mac.tail1234.ts.net", "192.168.1.42"]
        )
        let dialed = connection.dialing("192.168.1.42")
        XCTAssertEqual(dialed.host, "192.168.1.42")
        XCTAssertEqual(dialed.baseURL?.absoluteString, "http://192.168.1.42:8810")
        XCTAssertEqual(dialed.hosts, connection.hosts)
        XCTAssertEqual(dialed.id, connection.id) // same pairing, same keychain entry
    }

    func testPromoteReordersAndKeepsEveryCandidate() {
        var connection = Connection(
            name: "Mac",
            host: "mac.tail1234.ts.net",
            port: 8810,
            hosts: ["mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"]
        )
        connection.promote("192.168.1.42")
        XCTAssertEqual(connection.host, "192.168.1.42")
        XCTAssertEqual(connection.hosts, ["192.168.1.42", "mac.tail1234.ts.net", "openmausbot-aa.local"])

        // A hand-typed address the list has never seen joins at the front —
        // the stored fallbacks remain worth walking behind it.
        connection.promote("10.0.0.7")
        XCTAssertEqual(connection.hosts?.first, "10.0.0.7")
        XCTAssertEqual(connection.hosts?.count, 4)
    }

    func testTypedRoutesKeepTailnetAheadOfAnActiveLANFallback() throws {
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
            endpoints: [lan, tailnet]
        )

        connection.promote(lan)

        XCTAssertEqual(connection.baseURL?.absoluteString, lan.url)
        XCTAssertEqual(connection.orderedEndpoints.map(\.url), [tailnet.url, lan.url])
    }

    func testPromotingAProtectedRouteLeadsAfterRestartDespiteAPriorityZeroLocalRoute() throws {
        let local = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810",
            kind: .lan,
            priority: 0
        ))
        let tailnet = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810",
            kind: .tailnet,
            priority: 100
        ))
        var connection = Connection(
            name: "Mac",
            host: local.host,
            port: local.port,
            activeEndpoint: local,
            endpoints: [local, tailnet]
        )

        XCTAssertEqual(
            connection.orderedEndpoints.map(\.kind),
            [.lan, .tailnet],
            "a hand-typed local route leads until a protected route wins"
        )

        connection.promote(tailnet)

        XCTAssertEqual(connection.activeEndpoint, tailnet)
        XCTAssertEqual(
            connection.orderedEndpoints.map(\.kind),
            [.tailnet, .lan],
            "the upgrade must live in the stored order, not only this process's rotation"
        )
        XCTAssertEqual(
            connection.automaticEndpoints.map(\.kind),
            [.tailnet],
            "the next launch must not retry the superseded cleartext route"
        )

        var persisted = try JSONDecoder().decode(
            Connection.self,
            from: try JSONEncoder().encode(connection)
        )
        XCTAssertEqual(persisted.orderedEndpoints.map(\.kind), [.tailnet, .lan])
        let rotation = CandidateRotation(endpoints: persisted.orderedEndpoints)
        XCTAssertEqual(rotation.currentEndpoint?.kind, .tailnet)
        XCTAssertTrue(rotation.endpoints.allSatisfy(\.protectsCredentials))

        // Typing the LAN address again is the escape hatch when the tailnet is down.
        persisted.resetRoutePolicy(selecting: local)
        XCTAssertEqual(persisted.orderedEndpoints.map(\.kind), [.lan])
    }

    func testAPriorityPreferredProtectedHeadOutranksTheActiveProtectedRoute() throws {
        // Two protected (tailnet) routes: the desktop advertises one with a
        // better priority than the one the phone is actively using. The
        // trust ratchet must not hoist the active route above another
        // protected head — only above a cleartext one.
        let advertised = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail5678.ts.net:8810",
            kind: .tailnet,
            priority: 0
        ))
        let active = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810",
            kind: .tailnet,
            priority: 100
        ))
        let connection = Connection(
            name: "Mac",
            host: active.host,
            port: active.port,
            activeEndpoint: active,
            endpoints: [active, advertised]
        )

        XCTAssertEqual(
            connection.orderedEndpoints.map(\.url),
            [advertised.url, active.url],
            "an advertised protected head keeps its priority lead over the active route"
        )
        XCTAssertEqual(connection.automaticEndpoints.map(\.url), [advertised.url, active.url])
    }

    func testADisallowedCleartextHeadCannotHoistTheActiveProtectedRoute() throws {
        let lan = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810",
            kind: .lan,
            priority: 0
        ))
        let advertised = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail5678.ts.net:8810",
            kind: .tailnet,
            priority: 50
        ))
        let active = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810",
            kind: .tailnet,
            priority: 100
        ))
        let connection = Connection(
            name: "Mac",
            host: active.host,
            port: active.port,
            activeEndpoint: active,
            endpoints: [lan, advertised, active],
            allowedRouteKinds: [.tailnet]
        )

        XCTAssertEqual(
            connection.orderedEndpoints.map(\.url),
            [advertised.url, active.url],
            "a route forbidden by policy must not influence protected-route ordering"
        )
    }

    func testPromotingAWorkingLegacyEndpointKeepsEveryLegacyFallback() throws {
        var connection = Connection(
            name: "Mac",
            host: "mac.tail1234.ts.net",
            port: 8810,
            hosts: ["mac.tail1234.ts.net", "192.168.1.42", "openmausbot-aa.local"]
        )
        let lan = try XCTUnwrap(CompanionEndpoint.direct(
            host: "192.168.1.42",
            port: 8810,
            priority: 1
        ))

        connection.promote(lan)

        XCTAssertNil(connection.endpoints)
        XCTAssertEqual(connection.orderedEndpoints.map(\.host), [
            "192.168.1.42", "mac.tail1234.ts.net", "openmausbot-aa.local",
        ])
    }

    func testTypedProtectedRotationPreservesSchemesAndPorts() throws {
        let advertised = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail5678.ts.net:8810",
            kind: .tailnet,
            priority: 0
        ))
        let active = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:9910",
            kind: .tailnet,
            priority: 100
        ))
        var rotation = CandidateRotation(endpoints: [advertised, active])

        XCTAssertEqual(rotation.currentEndpoint, advertised)
        XCTAssertEqual(rotation.advanceEndpoint(), active)
        XCTAssertEqual(rotation.promotedEndpoints(), [active, advertised])
    }

    func testTailnetKindRequiresATailscaleMagicDNSName() {
        XCTAssertNil(CompanionEndpoint(
            url: "http://public.example:8810",
            kind: .tailnet,
            priority: 100
        ))
        XCTAssertNotNil(CompanionEndpoint(
            url: "http://mac.example-tailnet.ts.net:8810",
            kind: .tailnet,
            priority: 100
        ))
    }

    func testManualAddressSelectionResetsInsteadOfWidensRoutePolicy() throws {
        let tailnetA = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail5678.ts.net:8810", kind: .tailnet, priority: 0
        ))
        let tailnetB = try XCTUnwrap(CompanionEndpoint(
            url: "http://mac.tail1234.ts.net:8810", kind: .tailnet, priority: 0
        ))
        let local = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.42:8810", kind: .lan, priority: 0
        ))
        let otherLocal = try XCTUnwrap(CompanionEndpoint(
            url: "http://192.168.1.99:8810", kind: .lan, priority: 0
        ))
        var connection = Connection(
            name: "Mac",
            host: tailnetA.host,
            port: tailnetA.port,
            activeEndpoint: tailnetA,
            endpoints: [tailnetA],
            allowedRouteKinds: [.tailnet]
        )

        connection.resetRoutePolicy(selecting: tailnetB)
        XCTAssertEqual(connection.allowedRouteKinds, [.tailnet])
        XCTAssertEqual(connection.allowedLocalRouteURLs, [])
        XCTAssertEqual(connection.orderedEndpoints.map(\.url), [tailnetB.url, tailnetA.url])

        connection.resetRoutePolicy(selecting: local)
        XCTAssertEqual(connection.allowedRouteKinds, [.lan])
        XCTAssertEqual(connection.allowedLocalRouteURLs, [local.url])
        XCTAssertEqual(connection.orderedEndpoints.map(\.kind), [.lan])
        XCTAssertFalse(connection.orderedEndpoints.contains { $0.kind == .tailnet })

        let refused = connection.dialing(tailnetB)
        XCTAssertEqual(refused.activeEndpoint, local)
        XCTAssertEqual(refused.baseURL?.absoluteString, local.url)
        XCTAssertEqual(connection.dialing(otherLocal).activeEndpoint, local)
    }
}
