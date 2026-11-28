import XCTest
@testable import CompanionCore

/// Address selection and fallback for a phone that pairs at home and then
/// leaves: the walk must reach the tailnet route, say plainly when this
/// iPhone's Tailscale is the problem, and survive a Tailscale rename.
final class TailnetReachabilityTests: XCTestCase {
    private let token = "omb_pair_" + String(repeating: "a", count: 43)
    private let oldName = "ct---user-mbp.tail1234.ts.net"
    private let newName = "ct-user-mbp.tail1234.ts.net"

    private func invite(address: String, routes: [[String: Any]], extra: String = "") throws -> PairingInvite {
        let data = try JSONSerialization.data(withJSONObject: routes)
        let encoded = data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        let url = try XCTUnwrap(URL(string:
            "chibi://pair?address=\(address)&token=\(token)&endpoints=\(encoded)\(extra)"))
        return try XCTUnwrap(PairingInvite.parse(url))
    }

    // MARK: - Public resolution of a tailnet name

    func testNameLookupTellsMagicDNSFromPublicDNS() {
        XCTAssertEqual(TailnetNameLookup.classify(["100.111.133.32"]), .tailnet)
        XCTAssertEqual(TailnetNameLookup.classify(["199.38.181.54", "100.111.133.32"]), .tailnet)
        XCTAssertEqual(TailnetNameLookup.classify(["199.38.181.54", "209.177.145.137", "2607:f740:f::688"]), .publicAddresses)
        XCTAssertEqual(TailnetNameLookup.classify([]), .unresolved)
        XCTAssertEqual(TailnetAddress.tailnetSuffix(of: "user-laptop.tail1234.ts.net"), "tail1234.ts.net")
        XCTAssertNil(TailnetAddress.tailnetSuffix(of: "user-laptop.local"))
    }

    func testPublicAnswerForATailnetNameBlamesTheDNSFilter() throws {
        let route = try XCTUnwrap(CompanionEndpoint(url: "http://user-laptop.tail1234.ts.net:8810", kind: .tailnet, priority: 0))
        let problem = ComputerConnectionProblem.classify(
            URLError(.timedOut), route: route, phoneTailnet: .connected, nameLookup: .publicAddresses
        )
        XCTAssertEqual(problem, .tailscaleNameResolvedPublicly(tailnet: "tail1234.ts.net"))
        XCTAssertTrue(problem.message.contains("forward tail1234.ts.net to 100.100.100.100"))
        XCTAssertFalse(problem.requiresPairing)
    }

    func testPublicAnswerDoesNotOverrideOtherCauses() throws {
        let route = try XCTUnwrap(CompanionEndpoint(url: "http://user-laptop.tail1234.ts.net:8810", kind: .tailnet, priority: 0))
        // Tailscale off on the phone: public answers are expected, the fix is to turn it on.
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.timedOut), route: route, phoneTailnet: .disconnected, nameLookup: .publicAddresses),
            .phoneTailscaleOff
        )
        // MagicDNS answered with the node: the computer itself is not answering.
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.timedOut), route: route, phoneTailnet: .connected, nameLookup: .tailnet),
            .computerUnreachableOnTailnet
        )
        // A LAN route never consults the tailnet lookup.
        let lan = try XCTUnwrap(CompanionEndpoint(url: "http://172.16.0.180:8810", kind: .lan, priority: 0))
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.timedOut), route: lan, phoneTailnet: .connected, nameLookup: .publicAddresses),
            .phoneAccessOffOrAsleep
        )
    }

    // MARK: - Tailnet address

    func testRecognizesOnlyTheTailscaleRange() {
        XCTAssertTrue(TailnetAddress.isTailnetIPv4("100.125.39.118"))
        XCTAssertTrue(TailnetAddress.isTailnetIPv4("100.64.0.1"))
        XCTAssertTrue(TailnetAddress.isTailnetIPv4("100.127.255.254"))
        XCTAssertFalse(TailnetAddress.isTailnetIPv4("100.63.0.1"))
        XCTAssertFalse(TailnetAddress.isTailnetIPv4("100.128.0.1"))
        XCTAssertFalse(TailnetAddress.isTailnetIPv4("10.0.12.54"))
        XCTAssertFalse(TailnetAddress.isTailnetIPv4("100.125.39"))
        XCTAssertFalse(TailnetAddress.isTailnetIPv4("100.125.39.300"))
        XCTAssertFalse(TailnetAddress.isTailnetIPv4("mac.ts.net"))
    }

    func testMagicDNSNamesAreNormalizedAndValidated() {
        XCTAssertEqual(TailnetAddress.magicDNSName("CT-User-MBP.tail1234.ts.net."), "ct-user-mbp.tail1234.ts.net")
        XCTAssertNil(TailnetAddress.magicDNSName("ts.net"))
        XCTAssertNil(TailnetAddress.magicDNSName("evil.example.com"))
        XCTAssertNil(TailnetAddress.magicDNSName("100.125.39.118"))
        XCTAssertNil(TailnetAddress.magicDNSName("a b.tail.ts.net"))
    }

    // MARK: - Is this iPhone on Tailscale?

    func testDetectsTailscaleFromTheTunnelInterface() {
        let wifi = NetworkInterfaceAddress(name: "en0", address: "192.168.1.20", isUp: true)
        let tunnel = NetworkInterfaceAddress(name: "utun4", address: "100.110.41.64", isUp: true)
        let otherVPN = NetworkInterfaceAddress(name: "utun2", address: "10.8.0.2", isUp: true)
        let carrierCGNAT = NetworkInterfaceAddress(name: "pdp_ip0", address: "100.72.1.9", isUp: true)
        XCTAssertEqual(PhoneTailnetState.detect([wifi, tunnel]), .connected)
        XCTAssertEqual(PhoneTailnetState.detect([wifi, otherVPN]), .disconnected)
        XCTAssertEqual(PhoneTailnetState.detect([carrierCGNAT]), .disconnected)
        XCTAssertEqual(
            PhoneTailnetState.detect([NetworkInterfaceAddress(name: "utun4", address: "100.110.41.64", isUp: false)]),
            .disconnected
        )
    }

    // MARK: - Diagnosis

    func testTailnetFailureWithTailscaleOffBlamesThePhone() throws {
        let route = try XCTUnwrap(CompanionEndpoint(url: "http://\(newName):8810", kind: .tailnet, priority: 0))
        for code in [URLError.Code.cannotFindHost, .timedOut, .cannotConnectToHost] {
            XCTAssertEqual(
                ComputerConnectionProblem.classify(URLError(code), route: route, phoneTailnet: .disconnected),
                .phoneTailscaleOff
            )
        }
        XCTAssertTrue(ComputerConnectionProblem.phoneTailscaleOff.message.contains("Tailscale on this iPhone"))
    }

    func testTailnetTimeoutWithTailscaleOnBlamesTheComputer() throws {
        let route = try XCTUnwrap(CompanionEndpoint(url: "http://\(newName):8810", kind: .tailnet, priority: 0))
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.timedOut), route: route, phoneTailnet: .connected),
            .computerUnreachableOnTailnet
        )
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.cannotFindHost), route: route, phoneTailnet: .connected),
            .tailscaleNameNotFound
        )
    }

    func testSignedOutAndLANFailuresAreUnchanged() throws {
        let tailnet = try XCTUnwrap(CompanionEndpoint(url: "http://\(newName):8810", kind: .tailnet, priority: 0))
        let lan = try XCTUnwrap(CompanionEndpoint(url: "http://10.0.12.54:8810", kind: .lan, priority: 0))
        XCTAssertEqual(
            ComputerConnectionProblem.classify(APIError.status(code: 401, message: "no"), route: tailnet, phoneTailnet: .disconnected),
            .needsPairing
        )
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.timedOut), route: lan, phoneTailnet: .disconnected),
            .phoneAccessOffOrAsleep
        )
    }

    func testBannerMessageNamesThePhonesTailscale() throws {
        let route = try XCTUnwrap(CompanionEndpoint(url: "http://\(newName):8810", kind: .tailnet, priority: 0))
        let message = ConnectionAdvice.message(for: .cannotFindHost, route: route, phoneTailnet: .disconnected)
        XCTAssertTrue(message.hasPrefix("Tailscale on this iPhone isn\u{2019}t connected"))
    }

    // MARK: - Pair at home, then leave

    func testPairedOnWiFiThenLeavingMovesToTheTailnetRoute() throws {
        let invited = try invite(address: "10.0.12.54%3A8810", routes: [
            ["url": "http://10.0.12.54:8810", "kind": "lan", "priority": 0],
            ["url": "http://\(newName):8810", "kind": "tailnet", "priority": 100],
        ], extra: "&tailnetAddress=100.125.39.118")
        let connection = invited.connection
        XCTAssertEqual(connection.tailnetAddress, "100.125.39.118")
        XCTAssertEqual(connection.automaticEndpoints.map(\.kind), [.lan, .tailnet])

        // At home the LAN route answers first.
        var rotation = CandidateRotation(endpoints: connection.orderedEndpoints)
        XCTAssertEqual(rotation.currentEndpoint?.kind, .lan)

        // In the car the LAN address times out; the walk must move on.
        let next = rotation.advanceEndpoint(after: URLError(.timedOut))
        XCTAssertEqual(next?.url, "http://\(newName):8810")

        // The tailnet route must not be abandoned for cleartext again.
        XCTAssertNil(rotation.advanceEndpoint(after: URLError(.cannotFindHost)))
        XCTAssertEqual(rotation.currentEndpoint?.kind, .tailnet)

        // If it fails because this iPhone's Tailscale dropped, say so.
        XCTAssertEqual(
            ComputerConnectionProblem.classify(URLError(.cannotFindHost), route: rotation.currentEndpoint, phoneTailnet: .disconnected),
            .phoneTailscaleOff
        )
    }

    func testPairedWithTailscaleNeverDialsTheLAN() throws {
        let invited = try invite(address: "\(newName)%3A8810", routes: [
            ["url": "http://\(newName):8810", "kind": "tailnet", "priority": 0],
            ["url": "http://10.0.12.54:8810", "kind": "lan", "priority": 200],
        ])
        XCTAssertEqual(invited.connection.automaticEndpoints.map(\.url), ["http://\(newName):8810"])
    }

    func testInviteIgnoresANonTailnetAddressIdentifier() throws {
        let invited = try invite(address: "\(newName)%3A8810", routes: [
            ["url": "http://\(newName):8810", "kind": "tailnet", "priority": 0],
        ], extra: "&tailnetAddress=8.8.8.8")
        XCTAssertNil(invited.connection.tailnetAddress)
    }

    // MARK: - Rename heal

    func testRenameMovesTheTailnetRouteToTheNewName() throws {
        let stale = try invite(address: "\(oldName)%3A8810", routes: [
            ["url": "http://\(oldName):8810", "kind": "tailnet", "priority": 0],
        ], extra: "&tailnetAddress=100.125.39.118").connection

        let healed = try XCTUnwrap(stale.healingTailnetRename(to: newName + "."))
        XCTAssertEqual(healed.automaticEndpoints.map(\.url), ["http://\(newName):8810"])
        XCTAssertEqual(healed.host, newName)
        XCTAssertEqual(healed.port, 8810)
        XCTAssertEqual(healed.tailnetHostName, "ct-user-mbp")
        XCTAssertEqual(healed.tailnetAddress, "100.125.39.118")
        XCTAssertEqual(healed.allowedRouteKinds, [.tailnet])

        // Already current: nothing to do.
        XCTAssertNil(healed.healingTailnetRename(to: newName))
        // A lookup that returned something that is not a tailnet name.
        XCTAssertNil(stale.healingTailnetRename(to: "attacker.example.com"))
    }

    func testRenameKeepsTheLANRouteOfAWiFiPairing() throws {
        let stale = try invite(address: "10.0.12.54%3A8810", routes: [
            ["url": "http://10.0.12.54:8810", "kind": "lan", "priority": 0],
            ["url": "http://\(oldName):8810", "kind": "tailnet", "priority": 100],
        ]).connection
        let healed = try XCTUnwrap(stale.healingTailnetRename(to: newName))
        XCTAssertEqual(healed.automaticEndpoints.map(\.url), [
            "http://10.0.12.54:8810",
            "http://\(newName):8810",
        ])
    }

    func testRenameNeverAddsATailnetRouteToALocalOnlyPolicy() throws {
        var local = try invite(address: "10.0.12.54%3A8810", routes: [
            ["url": "http://10.0.12.54:8810", "kind": "lan", "priority": 0],
        ]).connection
        local.allowedRouteKinds = [.lan]
        XCTAssertNil(local.healingTailnetRename(to: newName))
    }
}
