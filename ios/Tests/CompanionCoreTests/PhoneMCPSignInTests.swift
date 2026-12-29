import XCTest
@testable import CompanionCore

final class PhoneMCPSignInTests: XCTestCase {
    private func grant(access: String = "access-1", refresh: String? = "refresh-1", expiresIn: TimeInterval? = 3600) -> PhoneMCPOAuth.Grant {
        PhoneMCPOAuth.Grant(accessToken: access, refreshToken: refresh, expiresAt: expiresIn.map { Date().addingTimeInterval($0) },
                            clientID: "phone-client", clientSecret: nil, authMethod: "none",
                            tokenEndpoint: URL(string: "https://auth.example.com/token")!, resource: "https://mcp.example.com")
    }
    private final class Box<T>: @unchecked Sendable { var value: T; init(_ value: T) { self.value = value } }

    func testPastedTokenIsUsedAsIs() async throws {
        let used = Box<[String?]>([])
        let result = try await PhoneMCPSignIn.withToken(grant: nil, pastedToken: "pasted", refresh: { _ in XCTFail("no refresh"); throw CancellationError() },
                                                         save: { _ in XCTFail("no save") }, operation: { token -> Int in used.value.append(token); return 7 })
        XCTAssertEqual(result, 7)
        XCTAssertEqual(used.value, ["pasted"])
    }

    func testValidTokenIsNotRefreshed() async throws {
        let refreshes = Box(0)
        let result = try await PhoneMCPSignIn.withToken(grant: grant(), pastedToken: nil, refresh: { g in refreshes.value += 1; return g },
                                                         save: { _ in XCTFail("no save") }, operation: { $0 })
        XCTAssertEqual(result, "access-1")
        XCTAssertEqual(refreshes.value, 0)
    }

    func testExpiredTokenIsRefreshedQuietlyBeforeTheCall() async throws {
        let saved = Box<[PhoneMCPOAuth.Grant?]>([])
        let result = try await PhoneMCPSignIn.withToken(
            grant: grant(expiresIn: -10), pastedToken: nil,
            refresh: { g in var n = g; n.accessToken = "access-2"; n.refreshToken = "refresh-2"; return n },
            save: { saved.value.append($0) }, operation: { $0 })
        XCTAssertEqual(result, "access-2")
        XCTAssertEqual(saved.value.map { $0?.accessToken }, ["access-2"])
    }

    /// The bug: a token the server refuses before the phone thinks it expired
    /// (or one saved without expires_in) was resent every turn.
    func testRefusedTokenIsRenewedAndRetriedOnce() async throws {
        let used = Box<[String?]>([])
        let saved = Box<[PhoneMCPOAuth.Grant?]>([])
        let result = try await PhoneMCPSignIn.withToken(
            grant: grant(expiresIn: nil), pastedToken: nil,
            refresh: { g in var n = g; n.accessToken = "access-2"; return n },
            save: { saved.value.append($0) },
            operation: { token -> String in
                used.value.append(token)
                if token == "access-1" { throw PhoneMCPClient.Failure.authentication }
                return "ok"
            })
        XCTAssertEqual(result, "ok")
        XCTAssertEqual(used.value, ["access-1", "access-2"])
        XCTAssertEqual(saved.value.map { $0?.accessToken }, ["access-2"])
    }

    func testDeadRefreshTokenIsDroppedSoTheNextTurnShowsSignIn() async {
        let saved = Box<[PhoneMCPOAuth.Grant?]>([])
        do {
            _ = try await PhoneMCPSignIn.withToken(
                grant: grant(expiresIn: -10), pastedToken: nil,
                refresh: { _ in throw PhoneMCPClient.Failure.authentication },
                save: { saved.value.append($0) }, operation: { $0 })
            XCTFail("expected sign-in required")
        } catch PhoneMCPClient.Failure.authentication {
        } catch { XCTFail("unexpected \(error)") }
        XCTAssertEqual(saved.value.count, 1)
        XCTAssertNil(saved.value[0], "the dead grant must be removed, not kept and retried every turn")
    }

    func testRenewedTokenRefusedTooDropsTheSignIn() async {
        let saved = Box<[PhoneMCPOAuth.Grant?]>([])
        let calls = Box(0)
        do {
            _ = try await PhoneMCPSignIn.withToken(
                grant: grant(), pastedToken: nil,
                refresh: { g in var n = g; n.accessToken = "access-2"; return n },
                save: { saved.value.append($0) },
                operation: { _ -> String in calls.value += 1; throw PhoneMCPClient.Failure.authentication })
            XCTFail("expected sign-in required")
        } catch PhoneMCPClient.Failure.authentication {
        } catch { XCTFail("unexpected \(error)") }
        XCTAssertEqual(calls.value, 2, "one retry, never a loop")
        XCTAssertEqual(saved.value.map { $0?.accessToken }, ["access-2", nil])
    }

    func testNoRefreshTokenRefusedDropsTheSignIn() async {
        let saved = Box<[PhoneMCPOAuth.Grant?]>([])
        do {
            _ = try await PhoneMCPSignIn.withToken(
                grant: grant(refresh: nil), pastedToken: nil,
                refresh: { _ in XCTFail("nothing to refresh with"); throw CancellationError() },
                save: { saved.value.append($0) },
                operation: { _ -> String in throw PhoneMCPClient.Failure.authentication })
            XCTFail("expected sign-in required")
        } catch PhoneMCPClient.Failure.authentication {
        } catch { XCTFail("unexpected \(error)") }
        XCTAssertEqual(saved.value.count, 1)
        XCTAssertNil(saved.value[0])
    }

    func testOfflineRefreshKeepsTheSignIn() async {
        let saved = Box<[PhoneMCPOAuth.Grant?]>([])
        do {
            _ = try await PhoneMCPSignIn.withToken(
                grant: grant(expiresIn: -10), pastedToken: nil,
                refresh: { _ in throw URLError(.notConnectedToInternet) },
                save: { saved.value.append($0) }, operation: { $0 })
            XCTFail("expected the network error")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .notConnectedToInternet)
        } catch { XCTFail("unexpected \(error)") }
        XCTAssertTrue(saved.value.isEmpty, "a network blip must never sign the person out")
    }

    func testNonAuthFailureIsNotRetried() async {
        let calls = Box(0)
        do {
            _ = try await PhoneMCPSignIn.withToken(
                grant: grant(), pastedToken: nil,
                refresh: { _ in XCTFail("no refresh for a server error"); throw CancellationError() },
                save: { _ in XCTFail("no save") },
                operation: { _ -> String in calls.value += 1; throw PhoneMCPClient.Failure.server(503) })
            XCTFail("expected the server error")
        } catch PhoneMCPClient.Failure.server(let code) {
            XCTAssertEqual(code, 503)
        } catch { XCTFail("unexpected \(error)") }
        XCTAssertEqual(calls.value, 1)
    }

    func testChibitekSignInIsRenewedOnceWhenRefused() async throws {
        let used = Box<[String?]>([])
        let result = try await PhoneMCPSignIn.withChibitek(token: { $0 ? "new" : "old" }, operation: { token -> Int in
            used.value.append(token)
            guard token == "new" else { throw PhoneMCPClient.Failure.authentication }
            return 7
        })
        XCTAssertEqual(result, 7)
        XCTAssertEqual(used.value, ["old", "new"])
    }

    func testChibitekSignInIsNotSentAgainWhenNothingNewCanBeHad() async {
        for renewed in [nil, "old"] {
            let calls = Box(0)
            do {
                try await PhoneMCPSignIn.withChibitek(token: { $0 ? renewed : "old" }, operation: { _ in
                    calls.value += 1
                    throw PhoneMCPClient.Failure.authentication
                })
                XCTFail("expected a refusal")
            } catch { guard case PhoneMCPClient.Failure.authentication = error else { return XCTFail("\(error)") } }
            XCTAssertEqual(calls.value, 1)
        }
    }

    func testChibitekSignInGoesOnlyToItsOwnServers() {
        typealias Policy = PocketChibiToolPolicy
        XCTAssertTrue(Policy.acceptsChibitekSignIn(Policy.nexus))
        XCTAssertTrue(Policy.acceptsChibitekSignIn(Policy.mochii))
        for address in ["https://mochii-mcp.example.invalid.example.com/api/mcp", "http://mochii-mcp.example.invalid/api/mcp",
                        "https://mochii-mcp.example.invalid/other", "https://mochii-mcp.example.invalid:8443/api/mcp", "https://user@mochii-mcp.example.invalid/api/mcp"] {
            XCTAssertFalse(Policy.acceptsChibitekSignIn(URL(string: address)!), address)
        }
    }
}
