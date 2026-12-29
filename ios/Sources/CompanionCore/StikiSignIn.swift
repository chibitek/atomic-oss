// Sign in with Chibitek (Stiki) on iPhone.
//
// The iPhone port of electron/stiki-signin.mjs. Atomic is a native public
// client of auth.example.invalid:
//
//   1. begin(): a fresh PKCE pair. The app opens
//      /auth/<provider>?native=1&platform=atomic&return_url=chibi://auth/callback
//      &app_challenge=<S256> in ASWebAuthenticationSession. The verifier stays
//      in this actor's memory.
//   2. Stiki redirects to chibi://auth/callback?code=... (or ?error=...).
//      handleCallback() accepts it only while a sign-in this actor started is
//      waiting, and only once.
//   3. POST /auth/native/exchange turns the code into a 24h access token and a
//      durable session.
//   4. POST /auth/native/refresh renews the access token before it expires;
//      the durable session rotates on every refresh.
//   5. signOut() clears the stored sign-in and revokes the durable session.
//   6. deleteAccount() calls DELETE /api/me (App Review 5.1.1), then clears.
//
// Atomic on iPhone is for Chibitek clients: a sign-in whose token names no
// organization is refused and never stored (fail closed). Nothing here logs
// or displays a token.
import CryptoKit
import Foundation

public enum StikiProvider: String, Codable, CaseIterable, Sendable {
    // Apple first: Sign in with Apple is offered on equal terms (App Review 4.8).
    case apple, google, microsoft

    public var label: String {
        switch self {
        case .apple: "Sign in with Apple"
        case .google: "Sign in with Google"
        case .microsoft: "Sign in with Microsoft"
        }
    }
}

public enum Stiki {
    public static let origin = URL(string: "https://auth.example.invalid")!
    /// Registered in Stiki's DEFAULT_NATIVE_REDIRECTS (exact-string match).
    public static let redirectURI = "chibi://auth/callback"
    public static let callbackScheme = "chibi"
    public static let platform = "atomic"
    /// How long a started sign-in waits for the browser to come back.
    public static let pendingTTL: TimeInterval = 10 * 60
    /// Refresh once the access token has less than this left.
    public static let refreshEarly: TimeInterval = 10 * 60
    /// A token with less than this left is not handed out.
    public static let minimumValidity: TimeInterval = 60
    static let requestTimeout: TimeInterval = 15
}

public enum StikiSignInError: String, Error, Equatable, Sendable, LocalizedError {
    case cancelled, expired, unverifiedIdentity, appleConnectRequired, membershipArchived, notInvited
    case noOrganization, workspaceForbidden, network, storeUnavailable, sessionEnded
    case failed, deletionIncomplete

    /// Stiki's named errors; anything else (a provider's own text) is .failed.
    public static func from(stikiCode raw: String) -> StikiSignInError {
        switch raw {
        case "unverified_identity": .unverifiedIdentity
        case "apple_connect_required": .appleConnectRequired
        case "membership_archived": .membershipArchived
        case "not_invited": .notInvited
        case "invalid_or_expired_code": .expired
        case "access_denied": .cancelled
        case "workspace_forbidden": .workspaceForbidden
        default: .failed
        }
    }

    public var errorDescription: String? {
        switch self {
        case .cancelled: "Sign-in was cancelled."
        case .expired: "That sign-in took too long. Try again."
        case .unverifiedIdentity: "chieOS couldn't verify this account. Use the work account your organization invited."
        case .appleConnectRequired:
            "This Apple ID isn't connected to your chieOS account yet. Sign in once with Google or Microsoft, connect Apple from your chieOS account at auth.example.invalid, then Sign in with Apple works here."
        case .membershipArchived: "Your access to your organization was turned off. Ask your organization's Administrator to restore it."
        case .notInvited, .noOrganization:
            "Atomic on iPhone is for chieOS subscribers. This account isn't part of a chieOS subscription yet. Ask your organization's Administrator to invite you, then sign in again."
        case .workspaceForbidden: "This account doesn't have access to that organization."
        case .network: "chieOS couldn't be reached. Check your connection and try again."
        case .storeUnavailable: "This iPhone couldn't save the sign-in. Unlock your iPhone and try again."
        case .sessionEnded: "Your chieOS sign-in ended. Sign in again to keep using chat on this iPhone."
        case .failed: "Sign-in didn't finish. Try again."
        case .deletionIncomplete: "Your account was deleted, but some chieOS apps haven't confirmed it yet. Chibitek will finish removing it. You have been signed out."
        }
    }
}

public struct StikiPKCE: Equatable, Sendable {
    public let verifier: String
    public let challenge: String

    /// RFC 7636 S256: a 32-byte random verifier and base64url(sha256(verifier)).
    public static func make(randomBytes: (Int) -> [UInt8] = StikiPKCE.systemRandom) -> StikiPKCE {
        let verifier = Data(randomBytes(32)).base64URLEncoded
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URLEncoded
        return StikiPKCE(verifier: verifier, challenge: challenge)
    }

    public static func systemRandom(_ count: Int) -> [UInt8] {
        var generator = SystemRandomNumberGenerator()
        return (0..<count).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
    }
}

public enum StikiCallback: Equatable, Sendable {
    case code(String)
    case error(StikiSignInError)

    private static let allowedKeys: Set<String> = ["code", "error", "platform"]

    /// Is this a chibi://auth/callback link at all (well formed or not)?
    public static func isCallbackLink(_ url: URL) -> Bool {
        url.scheme?.lowercased() == Stiki.callbackScheme && url.host?.lowercased() == "auth" && url.path == "/callback"
    }

    /// The result a chibi://auth/callback link carries, or nil when the value
    /// is not exactly that link. A fragment is ignored: browsers carry the
    /// provider's own "#" through every redirect, and nothing is read from it.
    public static func parse(_ url: URL) -> StikiCallback? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == Stiki.callbackScheme, parts.host == "auth", parts.path == "/callback",
              parts.user == nil, parts.password == nil, parts.port == nil else { return nil }
        let items = parts.queryItems ?? []
        let keys = items.map(\.name)
        guard keys.allSatisfy(allowedKeys.contains), Set(keys).count == keys.count else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        if let platform = value("platform"), platform != Stiki.platform { return nil }
        let code = value("code"), error = value("error")
        guard (code == nil) != (error == nil) else { return nil }
        if let code {
            guard (32...256).contains(code.count), code.allSatisfy(Self.isCodeCharacter) else { return nil }
            return .code(code)
        }
        guard let error, !error.isEmpty, error.count <= 500 else { return nil }
        return .error(.from(stikiCode: error))
    }

    /// What a link looks like, for the log. Never a value from it.
    public static func shape(_ url: URL) -> String {
        let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let known = (parts?.queryItems ?? []).map { allowedKeys.contains($0.name) ? $0.name : "other" }
        return "link=\(isCallbackLink(url)) keys=\(known.joined(separator: ",")) fragment=\(parts?.fragment != nil)"
    }

    private static func isCodeCharacter(_ c: Character) -> Bool {
        c.isASCII && (c.isLetter || c.isNumber || c == "-" || c == "_")
    }
}

public extension Stiki {
    static func signInURL(provider: StikiProvider, challenge: String, origin: URL = Stiki.origin) -> URL {
        var parts = URLComponents(url: origin.appendingPathComponent("auth/\(provider.rawValue)"), resolvingAgainstBaseURL: false)!
        parts.queryItems = [
            URLQueryItem(name: "native", value: "1"),
            URLQueryItem(name: "platform", value: Stiki.platform),
            URLQueryItem(name: "return_url", value: Stiki.redirectURI),
            URLQueryItem(name: "app_challenge", value: challenge),
        ]
        return parts.url!
    }
}

/// Who the token names. Read for display and the org gate only; every
/// Chibitek service verifies the token itself.
public struct StikiIdentity: Equatable, Sendable {
    public let userId: String
    public let name: String
    public let orgId: String?
    public let orgName: String?
    public let expiresAt: Date

    public static func from(token: String) -> StikiIdentity? {
        guard token.utf8.count <= 16_384 else { return nil }
        let segments = token.split(separator: ".", omittingEmptySubsequences: false)
        guard segments.count == 3, segments.allSatisfy({ !$0.isEmpty && $0.allSatisfy(Self.isBase64URL) }),
              let payload = Data(base64URLEncoded: String(segments[1])),
              let claims = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else { return nil }
        func text(_ key: String, _ max: Int) -> String? {
            guard let value = claims[key] as? String, !value.isEmpty, value.count <= max else { return nil }
            return value
        }
        guard let userId = text("sub", 200), let exp = (claims["exp"] as? NSNumber)?.doubleValue, exp.isFinite else { return nil }
        return StikiIdentity(
            userId: userId,
            name: text("name", 200) ?? text("email", 320) ?? "",
            orgId: text("org_id", 200),
            orgName: text("org_name", 200),
            expiresAt: Date(timeIntervalSince1970: exp)
        )
    }

    private static func isBase64URL(_ c: Character) -> Bool {
        c.isASCII && (c.isLetter || c.isNumber || c == "-" || c == "_")
    }
}

/// The stored sign-in. Kept only in the device Keychain.
public struct StikiSession: Codable, Equatable, Sendable {
    public var accessToken: String
    public var durableSession: String?
    public var expiresAt: Date
    public var provider: StikiProvider
    public var orgName: String?

    public init(accessToken: String, durableSession: String?, expiresAt: Date, provider: StikiProvider, orgName: String?) {
        self.accessToken = accessToken; self.durableSession = durableSession
        self.expiresAt = expiresAt; self.provider = provider; self.orgName = orgName
    }

    /// The identity, or nil when the stored value is not a usable org sign-in.
    public var identity: StikiIdentity? {
        guard let identity = StikiIdentity.from(token: accessToken), identity.orgId != nil else { return nil }
        if let durableSession, !StikiSession.isOpaque(durableSession) { return nil }
        return identity
    }

    static func isOpaque(_ value: String) -> Bool {
        (16...4096).contains(value.count) && value.allSatisfy { c in
            c.isASCII && (c.isLetter || c.isNumber || "._~+/=-".contains(c))
        }
    }
}

public protocol StikiSessionStore: Sendable {
    /// nil only when there is no stored sign-in; throws when it can't be read.
    func load() throws -> StikiSession?
    /// nil removes the stored sign-in.
    func save(_ session: StikiSession?) throws
}

/// The HTTP calls to auth.example.invalid. Fixed origin, no redirects, no
/// cookies, bounded time.
public final class StikiAuthClient: NSObject, @unchecked Sendable {
    public struct Tokens: Equatable, Sendable {
        public let accessToken: String
        public let durableSession: String?
        public let expiresAt: Date
        public let identity: StikiIdentity
    }
    public enum Refresh: Equatable, Sendable {
        case tokens(Tokens)
        /// Stiki ended the durable session (401): sign out.
        case ended
        /// Network or server trouble: keep the sign-in and try later.
        case retry
    }
    public enum Exchange: Equatable, Sendable {
        case tokens(Tokens)
        case refused(StikiSignInError)
    }
    public enum Deletion: Equatable, Sendable {
        case deleted
        case incomplete
        case unauthorized
        case failed
    }

    let origin: URL
    private let session: URLSession

    public init(origin: URL = Stiki.origin, protocolClasses: [AnyClass]? = nil) {
        self.origin = origin
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = Stiki.requestTimeout
        configuration.timeoutIntervalForResource = Stiki.requestTimeout
        if let protocolClasses { configuration.protocolClasses = protocolClasses }
        let holder = RedirectRefusal()
        session = URLSession(configuration: configuration, delegate: holder, delegateQueue: nil)
        super.init()
    }

    private final class RedirectRefusal: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    }

    struct Reply { let status: Int; let body: [String: Any]? }
    struct NetworkFailure: Error {}

    func request(_ method: String, _ path: String, body: [String: Any]? = nil, bearer: String? = nil) async throws -> Reply {
        var request = URLRequest(url: origin.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) } catch { throw NetworkFailure() }
        guard let http = response as? HTTPURLResponse else { throw NetworkFailure() }
        guard data.count <= 256 * 1024 else { return Reply(status: http.statusCode, body: nil) }
        return Reply(status: http.statusCode, body: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any])
    }

    static func tokens(from body: [String: Any]?, now: Date) -> Tokens? {
        guard let body, let access = body["access_token"] as? String, let identity = StikiIdentity.from(token: access),
              (body["token_type"] as? String)?.lowercased() == "bearer" else { return nil }
        let durable = body["durable_session"] as? String
        if body["durable_session"] != nil, !(body["durable_session"] is NSNull) {
            guard let durable, StikiSession.isOpaque(durable) else { return nil }
        }
        var expiresAt = identity.expiresAt
        if let lifetime = (body["expires_in"] as? NSNumber)?.doubleValue, lifetime.isFinite, lifetime > 0 {
            expiresAt = min(expiresAt, now.addingTimeInterval(lifetime))
        }
        return Tokens(accessToken: access, durableSession: durable, expiresAt: expiresAt, identity: identity)
    }

    public func exchange(code: String, verifier: String, now: Date = Date()) async throws -> Exchange {
        let reply = try await request("POST", "auth/native/exchange", body: [
            "code": code, "code_verifier": verifier, "redirect_uri": Stiki.redirectURI,
        ])
        guard (200..<300).contains(reply.status) else {
            return .refused(.from(stikiCode: reply.body?["error"] as? String ?? ""))
        }
        guard let tokens = Self.tokens(from: reply.body, now: now) else { return .refused(.failed) }
        return .tokens(tokens)
    }

    public func refresh(durableSession: String, now: Date = Date()) async -> Refresh {
        guard let reply = try? await request("POST", "auth/native/refresh", body: ["durable_session": durableSession]) else { return .retry }
        if reply.status == 401 { return .ended }
        guard (200..<300).contains(reply.status), let tokens = Self.tokens(from: reply.body, now: now) else { return .retry }
        return .tokens(tokens)
    }

    /// Best effort: the local sign-in is cleared either way.
    public func logout(durableSession: String) async {
        _ = try? await request("POST", "auth/native/logout", body: ["durable_session": durableSession])
    }

    /// The org name from Stiki's /api/me, when the token has none.
    public func organizationName(bearer: String) async -> String? {
        guard let reply = try? await request("GET", "api/me", bearer: bearer), (200..<300).contains(reply.status),
              let org = reply.body?["org"] as? [String: Any], let name = org["name"] as? String,
              !name.isEmpty, name.count <= 200 else { return nil }
        return name
    }

    /// DELETE /api/me: Stiki's self-service deletion of the caller's own
    /// Chibitek identity. 502 means deleted, but not every platform confirmed.
    public func deleteAccount(bearer: String) async -> Deletion {
        guard let reply = try? await request("DELETE", "api/me", bearer: bearer) else { return .failed }
        switch reply.status {
        case 200..<300: return (reply.body?["ok"] as? Bool) == false ? .incomplete : .deleted
        case 502: return .incomplete
        case 401: return .unauthorized
        default: return .failed
        }
    }
}

public enum StikiStatus: Equatable, Sendable {
    case signedOut
    case waiting(StikiProvider)
    case finishing
    case signedIn(name: String, orgName: String?, provider: StikiProvider)

    public var isSignedIn: Bool { if case .signedIn = self { true } else { false } }
}

/// The sign-in state machine for this iPhone. Every dependency is injected so
/// it runs under test without a browser, the Keychain or the network.
public actor StikiSignIn {
    private struct Pending { let verifier: String; let provider: StikiProvider; let expiresAt: Date }

    private let client: StikiAuthClient
    private let store: StikiSessionStore
    private let now: @Sendable () -> Date
    private let randomBytes: @Sendable (Int) -> [UInt8]
    private var pending: Pending?
    private var finishing = false
    private var refreshing: Task<Void, Never>?
    private var generation = 0
    public private(set) var lastError: StikiSignInError?

    public init(client: StikiAuthClient = StikiAuthClient(), store: StikiSessionStore,
                now: @escaping @Sendable () -> Date = { Date() },
                randomBytes: @escaping @Sendable (Int) -> [UInt8] = { StikiPKCE.systemRandom($0) }) {
        self.client = client; self.store = store; self.now = now; self.randomBytes = randomBytes
    }

    /// A usable stored sign-in. An unreadable or non-org value reads as none.
    private func stored() -> StikiSession? {
        guard let session = try? store.load(), session.identity != nil else { return nil }
        return session
    }

    public func status() -> StikiStatus {
        if let p = pending, p.expiresAt <= now() { pending = nil }
        if finishing { return .finishing }
        if let pending { return .waiting(pending.provider) }
        if let session = stored(), let identity = session.identity, identity.expiresAt > now() || session.durableSession != nil {
            return .signedIn(name: identity.name, orgName: identity.orgName ?? session.orgName, provider: session.provider)
        }
        return .signedOut
    }

    /// The URL to open in ASWebAuthenticationSession.
    public func begin(_ provider: StikiProvider) -> URL {
        let pair = StikiPKCE.make(randomBytes: randomBytes)
        pending = Pending(verifier: pair.verifier, provider: provider, expiresAt: now().addingTimeInterval(Stiki.pendingTTL))
        lastError = nil
        return Stiki.signInURL(provider: provider, challenge: pair.challenge, origin: client.origin)
    }

    /// The browser was closed or failed before a callback.
    public func cancel(_ error: StikiSignInError = .cancelled) {
        guard pending != nil else { return }
        pending = nil
        lastError = error
    }

    /// The callback URL ASWebAuthenticationSession returned. Returns the error
    /// that ended the sign-in, or nil on success. A link no sign-in from this
    /// actor was waiting for is ignored (.failed, nothing stored).
    @discardableResult
    public func handleCallback(_ url: URL) async -> StikiSignInError? {
        guard let pending else { return .failed }
        self.pending = nil
        guard let callback = StikiCallback.parse(url) else { return fail(.failed) }
        guard pending.expiresAt > now() else { return fail(.expired) }
        let code: String
        switch callback {
        case .error(let error): return fail(error)
        case .code(let value): code = value
        }
        finishing = true
        defer { finishing = false }
        generation += 1
        let started = generation
        let result: StikiAuthClient.Exchange
        do { result = try await client.exchange(code: code, verifier: pending.verifier, now: now()) } catch { return fail(.network) }
        let tokens: StikiAuthClient.Tokens
        switch result {
        case .refused(let error): return fail(error)
        case .tokens(let value): tokens = value
        }
        // Chibitek clients only: no organization, no sign-in. Revoke what was minted.
        guard tokens.identity.orgId != nil else {
            if let durable = tokens.durableSession { await client.logout(durableSession: durable) }
            return fail(.noOrganization)
        }
        let orgName: String?
        if let name = tokens.identity.orgName { orgName = name } else { orgName = await client.organizationName(bearer: tokens.accessToken) }
        guard started == generation else {
            if let durable = tokens.durableSession { await client.logout(durableSession: durable) }
            return nil
        }
        let previous = stored()
        do {
            try store.save(StikiSession(accessToken: tokens.accessToken, durableSession: tokens.durableSession,
                                        expiresAt: tokens.expiresAt, provider: pending.provider, orgName: orgName))
        } catch {
            if let durable = tokens.durableSession { await client.logout(durableSession: durable) }
            return fail(.storeUnavailable)
        }
        if let old = previous?.durableSession, old != tokens.durableSession { await client.logout(durableSession: old) }
        lastError = nil
        return nil
    }

    private func fail(_ error: StikiSignInError) -> StikiSignInError {
        lastError = error
        return error
    }

    /// Renews the access token with the durable session. Concurrent callers
    /// share one request.
    public func refresh() async {
        if let refreshing { return await refreshing.value }
        let task = Task { await self.performRefresh() }
        refreshing = task
        await task.value
        refreshing = nil
    }

    private func performRefresh() async {
        guard let session = stored(), let durable = session.durableSession else { return }
        let started = generation
        let result = await client.refresh(durableSession: durable, now: now())
        guard started == generation else {
            if case .tokens(let t) = result, let d = t.durableSession { await client.logout(durableSession: d) }
            return
        }
        switch result {
        case .retry: return
        case .ended:
            clearLocally(.sessionEnded)
        case .tokens(let tokens):
            guard tokens.identity.orgId != nil else {
                if let d = tokens.durableSession { await client.logout(durableSession: d) }
                clearLocally(.noOrganization)
                return
            }
            let orgName = tokens.identity.orgName ?? session.orgName
            // If saving fails the old durable session is already rotated away;
            // the next refresh is refused and signs this phone out.
            try? store.save(StikiSession(accessToken: tokens.accessToken, durableSession: tokens.durableSession,
                                         expiresAt: tokens.expiresAt, provider: session.provider, orgName: orgName))
        }
    }

    private func clearLocally(_ reason: StikiSignInError) {
        generation += 1
        try? store.save(nil)
        lastError = reason
    }

    /// A current access token, refreshed first when close to expiry; nil
    /// when signed out or when no valid token can be had.
    public func accessToken() async -> String? {
        guard var session = stored() else { return nil }
        if session.expiresAt.timeIntervalSince(now()) <= Stiki.refreshEarly, session.durableSession != nil {
            await refresh()
            guard let renewed = stored() else { return nil }
            session = renewed
        }
        if session.expiresAt.timeIntervalSince(now()) > Stiki.minimumValidity { return session.accessToken }
        if session.durableSession == nil { clearLocally(.sessionEnded) }
        return nil
    }

    /// A token Stiki has not refused yet: renews the session first when
    /// forceRefresh is set (Stiki answered 401 to the current one). nil when
    /// signed out or when no newer token can be had right now.
    public func accessToken(forceRefresh: Bool) async -> String? {
        guard forceRefresh else { return await accessToken() }
        guard let session = stored() else { return nil }
        guard session.durableSession != nil else { clearLocally(.sessionEnded); return nil }
        await refresh()
        guard let renewed = stored(), renewed.accessToken != session.accessToken,
              renewed.expiresAt.timeIntervalSince(now()) > Stiki.minimumValidity else { return nil }
        return renewed.accessToken
    }

    /// Who is signed in, and to which organization; nil when signed out.
    public func identity() -> StikiIdentity? {
        guard case .signedIn = status() else { return nil }
        return stored()?.identity
    }

    /// Clears the stored sign-in, then revokes the durable session.
    @discardableResult
    public func signOut() async -> Bool {
        pending = nil
        let session = try? store.load()
        generation += 1
        do { try store.save(nil) } catch { lastError = .storeUnavailable; return false }
        lastError = nil
        if let durable = session?.durableSession { await client.logout(durableSession: durable) }
        return true
    }

    /// Deletes this person's Chibitek account through Stiki (DELETE /api/me),
    /// then signs out. Returns nil when the account was deleted.
    public func deleteAccount() async -> StikiSignInError? {
        guard let token = await accessToken() else { return fail(.sessionEnded) }
        let durable = stored()?.durableSession
        let outcome = await client.deleteAccount(bearer: token)
        switch outcome {
        case .deleted, .incomplete:
            // The identity is gone either way; never keep a sign-in to it.
            generation += 1
            try? store.save(nil)
            if let durable { await client.logout(durableSession: durable) }
            lastError = outcome == .incomplete ? .deletionIncomplete : nil
            return lastError
        case .unauthorized: clearLocally(.sessionEnded); return .sessionEnded
        case .failed: return fail(.failed)
        }
    }
}

extension Data {
    var base64URLEncoded: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    init?(base64URLEncoded value: String) {
        var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64.append("=") }
        self.init(base64Encoded: base64)
    }
}
