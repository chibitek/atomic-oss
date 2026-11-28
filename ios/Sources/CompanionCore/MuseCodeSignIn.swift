// "Sign in with Meta" for Muse Code, started from the phone. Muse Code is a
// CLI, so it runs on the paired computer and signs in there: the computer
// starts Muse Code's own device sign-in (`muse login`) and the phone shows
// Meta's page and the code, so the person can approve it on the phone. The
// sign-in is saved by Muse Code on the computer; nothing is stored here.
// The computer's side is server/drivers/muse-code-login.ts.
import Foundation

/// The Muse Code engine's instance on the computer (server/config.ts).
public let museCodeInstanceId = "museCode"

/// `/api/instances/museCode/auth/{start,status}`, as the server sends it.
public struct EngineSignIn: Codable, Hashable, Sendable {
    /// waiting, succeeded, failed, expired or cancelled.
    public var phase: String
    public var flowId: String?
    public var authorizationUrl: String?
    public var userCode: String?
    public var expiresAt: String?
    public var message: String?

    public init(phase: String, flowId: String? = nil, authorizationUrl: String? = nil, userCode: String? = nil,
                expiresAt: String? = nil, message: String? = nil) {
        self.phase = phase
        self.flowId = flowId
        self.authorizationUrl = authorizationUrl
        self.userCode = userCode
        self.expiresAt = expiresAt
        self.message = message
    }

    public var isWaiting: Bool { phase == "waiting" }

    /// The code, only in the shape Meta's page shows (ABCD-EFGH).
    public var safeUserCode: String? {
        guard let userCode, userCode.range(of: #"^[A-Z0-9]{4,8}-[A-Z0-9]{4,8}$"#, options: .regularExpression) != nil
        else { return nil }
        return userCode
    }

    /// Meta's device page, and nothing else: https://auth.meta.com/oauth/device/,
    /// with at most this flow's own code in the query. A link from anywhere
    /// else is never opened.
    public var safeLink: URL? {
        guard let raw = authorizationUrl, let parts = URLComponents(string: raw), let code = safeUserCode,
              parts.scheme == "https", parts.host == "auth.meta.com", parts.port == nil,
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              parts.path.range(of: #"^/(oauth/)?device/?$"#, options: .regularExpression) != nil
        else { return nil }
        let query = parts.queryItems ?? []
        guard query.isEmpty || (query.count == 1 && query[0].name == "code" && query[0].value == code) else { return nil }
        return parts.url
    }
}

struct EngineSignInResponse: Decodable { let auth: EngineSignIn }
