import Foundation
import XCTest
@testable import CompanionCore

private final class StikiStub: URLProtocol {
    struct Seen { let method: String; let path: String; let body: [String: Any]?; let authorization: String? }
    static var handler: ((Seen) -> (Int, Any?))?
    static var seen: [Seen] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
        }
        let seen = Seen(method: request.httpMethod ?? "GET", path: request.url!.path,
                        body: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                        authorization: request.value(forHTTPHeaderField: "Authorization"))
        Self.seen.append(seen)
        let (status, reply) = Self.handler?(seen) ?? (500, nil)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [:])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.flatMap { try? JSONSerialization.data(withJSONObject: $0) } ?? Data())
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class MemoryStore: StikiSessionStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: StikiSession?
    var failSaves = false
    init(_ value: StikiSession? = nil) { self.value = value }
    func load() throws -> StikiSession? { lock.lock(); defer { lock.unlock() }; return value }
    func save(_ session: StikiSession?) throws {
        lock.lock(); defer { lock.unlock() }
        if failSaves { throw CocoaError(.fileWriteNoPermission) }
        value = session
    }
}

private final class Clock: @unchecked Sendable {
    var now = Date(timeIntervalSince1970: 2_000_000_000)
}

/// An unsigned test token: the phone reads claims only; services verify.
private func token(sub: String = "user-1", org: String? = "org-1", orgName: String? = "Example Org", exp: TimeInterval) -> String {
    var claims: [String: Any] = ["sub": sub, "name": "Jordan", "exp": exp]
    if let org { claims["org_id"] = org }
    if let orgName { claims["org_name"] = orgName }
    let header = Data(#"{"alg":"RS256","typ":"JWT"}"#.utf8).base64URLEncoded
    let payload = try! JSONSerialization.data(withJSONObject: claims).base64URLEncoded
    return "\(header).\(payload).c2lnbmF0dXJl"
}

private let code = String(repeating: "a", count: 43)
private let durable1 = "durable-session-0001"
private let durable2 = "durable-session-0002"

final class StikiSignInTests: XCTestCase {
    private var clock = Clock()

    override func setUp() {
        super.setUp()
        StikiStub.handler = nil
        StikiStub.seen = []
        clock = Clock()
    }

    private func machine(_ store: MemoryStore) -> StikiSignIn {
        let clock = self.clock
        return StikiSignIn(client: StikiAuthClient(protocolClasses: [StikiStub.self]), store: store, now: { clock.now })
    }

    private func callback(_ query: String) -> URL { URL(string: "chibi://auth/callback?\(query)")! }

    // MARK: Pure parts

    func testPKCEMatchesRFC7636AppendixB() {
        let bytes: [UInt8] = [116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186,
                              22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121]
        let pair = StikiPKCE.make(randomBytes: { _ in bytes })
        XCTAssertEqual(pair.verifier, "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(pair.challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    func testSignInURLForEveryProviderUsesTheRegisteredNativeRedirect() throws {
        XCTAssertEqual(StikiProvider.allCases, [.apple, .google, .microsoft])
        for provider in StikiProvider.allCases {
            let url = Stiki.signInURL(provider: provider, challenge: "challenge")
            let parts = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
            XCTAssertEqual(parts.scheme, "https")
            XCTAssertEqual(parts.host, "auth.example.invalid")
            XCTAssertEqual(parts.path, "/auth/\(provider.rawValue)")
            let query = Dictionary(uniqueKeysWithValues: (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") })
            XCTAssertEqual(query, ["native": "1", "platform": "atomic", "return_url": "chibi://auth/callback", "app_challenge": "challenge"])
        }
    }

    func testCallbackParsingAcceptsOnlyTheExactLink() {
        XCTAssertEqual(StikiCallback.parse(callback("code=\(code)")), .code(code))
        XCTAssertEqual(StikiCallback.parse(callback("code=\(code)&platform=atomic")), .code(code))
        XCTAssertEqual(StikiCallback.parse(callback("error=not_invited")), .error(.notInvited))
        XCTAssertEqual(StikiCallback.parse(callback("error=access_denied")), .error(.cancelled))
        XCTAssertEqual(StikiCallback.parse(callback("error=apple_connect_required")), .error(.appleConnectRequired))
        XCTAssertEqual(StikiCallback.parse(callback("error=something_else")), .error(.failed))
        XCTAssertNil(StikiCallback.parse(callback("code=\(code)&platform=mochii")))
        XCTAssertNil(StikiCallback.parse(callback("code=\(code)&error=x")))
        XCTAssertNil(StikiCallback.parse(callback("code=short")))
        XCTAssertNil(StikiCallback.parse(callback("code=\(code)&extra=1")))
        XCTAssertNil(StikiCallback.parse(callback("code=\(code)&code=\(code)")))
        XCTAssertNil(StikiCallback.parse(URL(string: "chibi://pair/callback?code=\(code)")!))
        XCTAssertNil(StikiCallback.parse(URL(string: "mochii://auth/callback?code=\(code)")!))
        XCTAssertTrue(StikiCallback.isCallbackLink(callback("code=x")))
        XCTAssertFalse(StikiCallback.isCallbackLink(URL(string: "chibi://pair?code=1")!))
    }

    func testCallbackIgnoresAFragmentCarriedThroughTheRedirects() {
        for fragment in ["#", "#sb=", "#code=other"] {
            XCTAssertEqual(StikiCallback.parse(callback("code=\(code)&platform=atomic\(fragment)")), .code(code))
        }
        XCTAssertNil(StikiCallback.parse(callback("platform=atomic#code=\(code)")))
        XCTAssertFalse(StikiCallback.shape(callback("code=\(code)&extra=secret#sb=secret")).contains("secret"))
        XCTAssertFalse(StikiCallback.shape(callback("code=\(code)")).contains(code))
    }

    func testIdentityRequiresAnOrganizationForAStoredSession() {
        let exp = clock.now.timeIntervalSince1970 + 3600
        let withOrg = StikiSession(accessToken: token(exp: exp), durableSession: durable1, expiresAt: clock.now, provider: .apple, orgName: nil)
        XCTAssertEqual(withOrg.identity?.orgId, "org-1")
        let noOrg = StikiSession(accessToken: token(org: nil, exp: exp), durableSession: durable1, expiresAt: clock.now, provider: .apple, orgName: nil)
        XCTAssertNil(noOrg.identity)
        XCTAssertNil(StikiIdentity.from(token: "not.a.jwt!"))
        XCTAssertNil(StikiIdentity.from(token: "a.b"))
    }

    // MARK: Sign-in

    func testSignInExchangesTheCodeAndStoresAnOrgSession() async throws {
        let store = MemoryStore()
        let access = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        StikiStub.handler = { seen in
            XCTAssertEqual(seen.path, "/auth/native/exchange")
            return (200, ["access_token": access, "token_type": "Bearer", "expires_in": 86_400, "durable_session": durable1])
        }
        let signIn = machine(store)
        let url = await signIn.begin(.apple)
        XCTAssertEqual(url.path, "/auth/apple")
        let waiting = await signIn.status()
        XCTAssertEqual(waiting, .waiting(.apple))
        let error = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertNil(error)
        let body = try XCTUnwrap(StikiStub.seen.first?.body)
        XCTAssertEqual(body["code"] as? String, code)
        XCTAssertEqual(body["redirect_uri"] as? String, "chibi://auth/callback")
        let verifier = try XCTUnwrap(body["code_verifier"] as? String)
        let challenge = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "app_challenge" }?.value
        XCTAssertEqual(StikiPKCE.make(randomBytes: { _ in Array(Data(base64URLEncoded: verifier)!) }).challenge, challenge)
        let saved = try XCTUnwrap(try store.load())
        XCTAssertEqual(saved.accessToken, access)
        XCTAssertEqual(saved.durableSession, durable1)
        XCTAssertEqual(saved.provider, .apple)
        let status = await signIn.status()
        XCTAssertEqual(status, .signedIn(name: "Jordan", orgName: "Example Org", provider: .apple))
        // Single use: the same link again is ignored.
        let again = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(again, .failed)
        XCTAssertEqual(StikiStub.seen.count, 1)
    }

    func testOrgNameFallsBackToStikiMe() async throws {
        let store = MemoryStore()
        let access = token(orgName: nil, exp: clock.now.timeIntervalSince1970 + 86_400)
        StikiStub.handler = { seen in
            if seen.path == "/api/me" {
                XCTAssertEqual(seen.authorization, "Bearer \(access)")
                return (200, ["org": ["name": "Example Org Two"]])
            }
            return (200, ["access_token": access, "token_type": "bearer", "durable_session": durable1])
        }
        let signIn = machine(store)
        _ = await signIn.begin(.microsoft)
        let error = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertNil(error)
        XCTAssertEqual(try store.load()?.orgName, "Example Org Two")
    }

    func testNoOrganizationFailsClosedAndRevokesTheMintedSession() async throws {
        let store = MemoryStore()
        let access = token(org: nil, orgName: nil, exp: clock.now.timeIntervalSince1970 + 86_400)
        StikiStub.handler = { seen in
            if seen.path == "/auth/native/logout" { return (200, ["ok": true]) }
            return (200, ["access_token": access, "token_type": "Bearer", "durable_session": durable1])
        }
        let signIn = machine(store)
        _ = await signIn.begin(.google)
        let error = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(error, .noOrganization)
        XCTAssertNil(try store.load())
        XCTAssertEqual(StikiStub.seen.map(\.path), ["/auth/native/exchange", "/auth/native/logout"])
        XCTAssertEqual(StikiStub.seen.last?.body?["durable_session"] as? String, durable1)
        let status = await signIn.status()
        XCTAssertEqual(status, .signedOut)
        XCTAssertEqual(StikiSignInError.noOrganization.errorDescription?.contains("chieOS subscribers"), true)
    }

    func testStikiErrorsEndTheSignInWithoutStoring() async throws {
        let store = MemoryStore()
        let signIn = machine(store)
        _ = await signIn.begin(.google)
        let notInvited = await signIn.handleCallback(callback("error=not_invited"))
        XCTAssertEqual(notInvited, .notInvited)
        XCTAssertTrue(StikiStub.seen.isEmpty)

        StikiStub.handler = { _ in (403, ["error": "unverified_identity"]) }
        _ = await signIn.begin(.google)
        let unverified = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(unverified, .unverifiedIdentity)
        StikiStub.handler = { _ in (403, ["error": "membership_archived"]) }
        _ = await signIn.begin(.google)
        let archived = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(archived, .membershipArchived)
        StikiStub.handler = { _ in (200, ["access_token": "not-a-token", "token_type": "Bearer"]) }
        _ = await signIn.begin(.google)
        let malformed = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(malformed, .failed)
        XCTAssertNil(try store.load())
    }

    func testCallbackWithoutAWaitingSignInIsIgnored() async {
        let store = MemoryStore()
        let signIn = machine(store)
        let error = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(error, .failed)
        XCTAssertTrue(StikiStub.seen.isEmpty)
    }

    func testExpiredSignInIsRefused() async {
        let store = MemoryStore()
        let signIn = machine(store)
        _ = await signIn.begin(.apple)
        clock.now = clock.now.addingTimeInterval(Stiki.pendingTTL + 1)
        let error = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(error, .expired)
        XCTAssertTrue(StikiStub.seen.isEmpty)
    }

    func testStoreFailureRevokesAndReports() async throws {
        let store = MemoryStore()
        store.failSaves = true
        let access = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        StikiStub.handler = { seen in
            seen.path == "/auth/native/logout" ? (200, nil) : (200, ["access_token": access, "token_type": "Bearer", "durable_session": durable1])
        }
        let signIn = machine(store)
        _ = await signIn.begin(.apple)
        let error = await signIn.handleCallback(callback("code=\(code)"))
        XCTAssertEqual(error, .storeUnavailable)
        XCTAssertEqual(StikiStub.seen.last?.path, "/auth/native/logout")
    }

    // MARK: Tokens

    func testAccessTokenRefreshesNearExpiryAndRotatesTheDurableSession() async throws {
        let old = token(exp: clock.now.timeIntervalSince1970 + 300)
        let store = MemoryStore(StikiSession(accessToken: old, durableSession: durable1, expiresAt: clock.now.addingTimeInterval(300), provider: .google, orgName: "Example Org"))
        let fresh = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        StikiStub.handler = { seen in
            XCTAssertEqual(seen.path, "/auth/native/refresh")
            XCTAssertEqual(seen.body?["durable_session"] as? String, durable1)
            return (200, ["access_token": fresh, "token_type": "Bearer", "expires_in": 86_400, "durable_session": durable2])
        }
        let signIn = machine(store)
        let current = await signIn.accessToken()
        XCTAssertEqual(current, fresh)
        XCTAssertEqual(try store.load()?.durableSession, durable2)
        XCTAssertEqual(try store.load()?.provider, .google)
    }

    func testValidTokenIsReturnedWithoutANetworkCall() async {
        let access = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        let store = MemoryStore(StikiSession(accessToken: access, durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        let current = await machine(store).accessToken()
        XCTAssertEqual(current, access)
        XCTAssertTrue(StikiStub.seen.isEmpty)
    }

    func testRefusedRefreshSignsOut() async throws {
        let store = MemoryStore(StikiSession(accessToken: token(exp: clock.now.timeIntervalSince1970 + 30), durableSession: durable1, expiresAt: clock.now.addingTimeInterval(30), provider: .apple, orgName: nil))
        StikiStub.handler = { _ in (401, ["error": "invalid_session"]) }
        let signIn = machine(store)
        let current = await signIn.accessToken()
        XCTAssertNil(current)
        XCTAssertNil(try store.load())
        let reason = await signIn.lastError
        XCTAssertEqual(reason, .sessionEnded)
    }

    func testNetworkTroubleKeepsTheSignIn() async throws {
        let store = MemoryStore(StikiSession(accessToken: token(exp: clock.now.timeIntervalSince1970 + 300), durableSession: durable1, expiresAt: clock.now.addingTimeInterval(300), provider: .apple, orgName: nil))
        StikiStub.handler = { _ in (503, nil) }
        let current = await machine(store).accessToken()
        XCTAssertNotNil(current, "still valid for 5 minutes")
        XCTAssertEqual(try store.load()?.durableSession, durable1)
    }

    func testStoredSessionWithoutOrganizationReadsAsSignedOut() async {
        let store = MemoryStore(StikiSession(accessToken: token(org: nil, exp: clock.now.timeIntervalSince1970 + 86_400), durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        let signIn = machine(store)
        let status = await signIn.status()
        XCTAssertEqual(status, .signedOut)
        let current = await signIn.accessToken()
        XCTAssertNil(current)
    }

    // MARK: Sign-out and deletion

    func testSignOutClearsThenRevokes() async throws {
        let store = MemoryStore(StikiSession(accessToken: token(exp: clock.now.timeIntervalSince1970 + 86_400), durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        StikiStub.handler = { _ in (200, ["ok": true]) }
        let signIn = machine(store)
        let ok = await signIn.signOut()
        XCTAssertTrue(ok)
        XCTAssertNil(try store.load())
        XCTAssertEqual(StikiStub.seen.map(\.path), ["/auth/native/logout"])
        XCTAssertEqual(StikiStub.seen.first?.body?["durable_session"] as? String, durable1)
    }

    func testDeleteAccountCallsStikiThenSignsOut() async throws {
        let access = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        let store = MemoryStore(StikiSession(accessToken: access, durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        StikiStub.handler = { seen in
            if seen.method == "DELETE" {
                XCTAssertEqual(seen.path, "/api/me")
                XCTAssertEqual(seen.authorization, "Bearer \(access)")
                return (200, ["ok": true, "propagation": ["changes": 1]])
            }
            return (200, nil)
        }
        let error = await machine(store).deleteAccount()
        XCTAssertNil(error)
        XCTAssertNil(try store.load())
        XCTAssertEqual(StikiStub.seen.map(\.method), ["DELETE", "POST"])
    }

    func testIncompleteDeletionStillSignsOutAndSaysSo() async throws {
        let store = MemoryStore(StikiSession(accessToken: token(exp: clock.now.timeIntervalSince1970 + 86_400), durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        StikiStub.handler = { seen in seen.method == "DELETE" ? (502, ["ok": false]) : (200, nil) }
        let error = await machine(store).deleteAccount()
        XCTAssertEqual(error, .deletionIncomplete)
        XCTAssertNil(try store.load())
    }

    func testFailedDeletionKeepsTheSignIn() async throws {
        let store = MemoryStore(StikiSession(accessToken: token(exp: clock.now.timeIntervalSince1970 + 86_400), durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        StikiStub.handler = { _ in (500, ["error": "boom"]) }
        let error = await machine(store).deleteAccount()
        XCTAssertEqual(error, .failed)
        XCTAssertNotNil(try store.load())
    }

    func testSessionRoundTripsThroughJSON() throws {
        let session = StikiSession(accessToken: token(exp: 1), durableSession: durable1, expiresAt: Date(timeIntervalSince1970: 5), provider: .microsoft, orgName: "Example Org")
        let decoded = try JSONDecoder().decode(StikiSession.self, from: JSONEncoder().encode(session))
        XCTAssertEqual(decoded, session)
    }

    // MARK: Hosted chat support

    func testForcedRefreshReturnsANewTokenEvenWhenTheOldOneLooksValid() async throws {
        let old = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        let fresh = token(exp: clock.now.timeIntervalSince1970 + 90_000)
        let store = MemoryStore(StikiSession(accessToken: old, durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        StikiStub.handler = { _ in (200, ["access_token": fresh, "token_type": "Bearer", "expires_in": 90_000, "durable_session": durable2]) }
        let signIn = machine(store)
        let unforced = await signIn.accessToken(forceRefresh: false)
        XCTAssertEqual(unforced, old)
        XCTAssertTrue(StikiStub.seen.isEmpty)
        let forced = await signIn.accessToken(forceRefresh: true)
        XCTAssertEqual(forced, fresh)
        XCTAssertEqual(StikiStub.seen.map(\.path), ["/auth/native/refresh"])
    }

    func testForcedRefreshNeverHandsBackTheRefusedToken() async throws {
        let old = token(exp: clock.now.timeIntervalSince1970 + 86_400)
        let store = MemoryStore(StikiSession(accessToken: old, durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .apple, orgName: nil))
        StikiStub.handler = { _ in (503, nil) }
        let signIn = machine(store)
        let forced = await signIn.accessToken(forceRefresh: true)
        XCTAssertNil(forced)
        XCTAssertNotNil(try store.load(), "network trouble keeps the sign-in")
    }

    func testIdentityNamesThePersonAndOrganizationOnlyWhenSignedIn() async {
        let access = token(sub: "user-7", org: "org-9", exp: clock.now.timeIntervalSince1970 + 86_400)
        let signIn = machine(MemoryStore(StikiSession(accessToken: access, durableSession: durable1, expiresAt: clock.now.addingTimeInterval(86_400), provider: .google, orgName: nil)))
        let identity = await signIn.identity()
        XCTAssertEqual(identity?.userId, "user-7")
        XCTAssertEqual(identity?.orgId, "org-9")
        let none = await machine(MemoryStore()).identity()
        XCTAssertNil(none)
    }
}
