import CryptoKit
import Foundation

/// MCP browser sign-in: protected-resource discovery (RFC 9728), authorization
/// server metadata (RFC 8414), dynamic registration (RFC 7591), and an
/// authorization code with PKCE S256 plus refresh. Every hop is HTTPS and
/// redirects are refused, as for the MCP connection itself.
public enum PhoneMCPOAuth {
    public static let redirect = URL(string: "chibi://mcp-oauth")!

    public struct Grant: Codable, Sendable, Equatable {
        public var accessToken: String
        public var refreshToken: String?
        public var expiresAt: Date?
        public let clientID: String
        public let clientSecret: String?
        public let authMethod: String
        public let tokenEndpoint: URL
        public let resource: String
        public func expired(at now: Date = Date()) -> Bool { expiresAt.map { $0 < now.addingTimeInterval(60) } ?? false }
    }
    /// One pending browser sign-in. Open `url`; pass the callback to `finish`.
    public struct Request: Sendable {
        public let url: URL
        let state: String
        let verifier: String
        let redirect: URL
        let client: Grant
    }
    public enum Failure: Error, LocalizedError, Equatable {
        case discovery, registration(String?), denied(String), state, token
        public var errorDescription: String? {
            switch self {
            case .discovery: "This server does not offer a browser sign-in that this iPhone can use. Add an access token instead."
            case .registration(let detail): "The server refused to register this iPhone for sign-in" + (detail.map { ": \($0)" } ?? ".")
            case .denied(let detail): "Sign-in did not finish: \(detail)"
            case .state: "The sign-in response did not match this request. Try again."
            case .token: "The server did not return a usable sign-in. Try again."
            }
        }
    }

    /// `redirect` is where the service sends the browser afterwards: this app's own address, or the
    /// `PhoneSignInReturn` address, which many services insist on.
    public static func begin(endpoint: URL, redirect: URL = redirect, protocolClasses: [AnyClass]? = nil) async throws -> Request {
        try PhoneMCPClient.validate(endpoint: endpoint, token: nil)
        let http = HTTP(protocolClasses: protocolClasses)
        // 1. Protected resource metadata: the 401 challenge names it; otherwise the well-known path.
        var probe = URLRequest(url: endpoint)
        probe.httpMethod = "POST"
        probe.httpBody = Data(#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"Atomic iOS","version":"1.0"}}}"#.utf8)
        probe.setValue("application/json", forHTTPHeaderField: "Content-Type")
        probe.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        let challenge = try? await http.send(probe).1.value(forHTTPHeaderField: "WWW-Authenticate")
        var candidates: [URL] = []
        if let hinted = challenge.flatMap(Self.resourceMetadata(in:)) { candidates.append(hinted) }
        let origin = "https://\(endpoint.host!)\(endpoint.port.map { ":\($0)" } ?? "")"
        let path = endpoint.path == "/" ? "" : endpoint.path
        candidates += [URL(string: origin + "/.well-known/oauth-protected-resource" + path)!,
                       URL(string: origin + "/.well-known/oauth-protected-resource")!]
        var resourceMeta: [String: PhoneToolJSON]?
        for url in candidates where Self.secure(url) && url.host == endpoint.host {
            if let found = try? await http.json(URLRequest(url: url)) { resourceMeta = found; break }
        }
        guard let resourceMeta, let resource = resourceMeta["resource"]?.stringValue,
              let resourceURL = URL(string: resource), resourceURL.host == endpoint.host,
              case let .array(servers)? = resourceMeta["authorization_servers"],
              let issuerText = servers.first?.stringValue, let issuer = URL(string: issuerText), Self.secure(issuer) else { throw Failure.discovery }

        // 2. Authorization server metadata, issuer-checked.
        let issuerPath = issuer.path == "/" ? "" : issuer.path
        let issuerOrigin = "https://\(issuer.host!)\(issuer.port.map { ":\($0)" } ?? "")"
        var meta: [String: PhoneToolJSON]?
        for text in [issuerOrigin + "/.well-known/oauth-authorization-server" + issuerPath,
                     issuerOrigin + issuerPath + "/.well-known/openid-configuration"] {
            if let found = try? await http.json(URLRequest(url: URL(string: text)!)),
               found["issuer"]?.stringValue?.trimmingSuffix("/") == issuerText.trimmingSuffix("/") { meta = found; break }
        }
        guard let meta,
              let authorize = meta["authorization_endpoint"]?.stringValue.flatMap(URL.init(string:)), Self.secure(authorize),
              let token = meta["token_endpoint"]?.stringValue.flatMap(URL.init(string:)), Self.secure(token),
              let register = meta["registration_endpoint"]?.stringValue.flatMap(URL.init(string:)), Self.secure(register),
              Self.strings(meta["code_challenge_methods_supported"])?.contains("S256") ?? true else { throw Failure.discovery }
        let methods = Self.strings(meta["token_endpoint_auth_methods_supported"]) ?? ["client_secret_basic"]
        guard let method = ["none", "client_secret_post", "client_secret_basic"].first(where: methods.contains) else { throw Failure.discovery }

        // 3. Dynamic client registration for this phone.
        let scopes = strings(resourceMeta["scopes_supported"])?.joined(separator: " ") ?? ""
        var registration = URLRequest(url: register)
        registration.httpMethod = "POST"
        registration.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var about = [
            "client_name": PhoneToolJSON.string("Atomic iOS"), "redirect_uris": .array([.string(redirect.absoluteString)]),
            "grant_types": .array([.string("authorization_code"), .string("refresh_token")]),
            "response_types": .array([.string("code")]), "token_endpoint_auth_method": .string(method)
        ]
        if !scopes.isEmpty { about["scope"] = .string(scopes) }
        registration.httpBody = try JSONEncoder().encode(about)
        let client: [String: PhoneToolJSON]
        do { client = try await http.json(registration) }
        catch let HTTP.Status.failed(_, body) { throw Failure.registration(body?["error_description"]?.stringValue) }
        guard let clientID = client["client_id"]?.stringValue, !clientID.isEmpty else { throw Failure.registration(nil) }
        let secret = client["client_secret"]?.stringValue
        let grant = Grant(accessToken: "", refreshToken: nil, expiresAt: nil, clientID: clientID, clientSecret: secret,
                          authMethod: secret == nil ? "none" : (client["token_endpoint_auth_method"]?.stringValue ?? method),
                          tokenEndpoint: token, resource: resource)

        // 4. Authorization request with PKCE.
        let verifier = random(32), state = random(16)
        let challengeValue = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        var components = URLComponents(url: authorize, resolvingAgainstBaseURL: false)!
        var query = components.queryItems ?? []
        query += [.init(name: "response_type", value: "code"), .init(name: "client_id", value: clientID),
                  .init(name: "redirect_uri", value: redirect.absoluteString), .init(name: "state", value: state),
                  .init(name: "code_challenge", value: challengeValue), .init(name: "code_challenge_method", value: "S256"),
                  .init(name: "resource", value: resource)]
        if !scopes.isEmpty { query.append(.init(name: "scope", value: scopes)) }
        components.queryItems = query
        return Request(url: components.url!, state: state, verifier: verifier, redirect: redirect, client: grant)
    }

    public static func finish(_ request: Request, callback: URL, protocolClasses: [AnyClass]? = nil) async throws -> Grant {
        guard callback.scheme == redirect.scheme, callback.host == redirect.host else { throw Failure.state }
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? {
            let found = items.filter { $0.name == name }
            return found.count == 1 ? found[0].value : nil
        }
        guard value("state") == request.state else { throw Failure.state }
        if let error = value("error") { throw Failure.denied(value("error_description") ?? error) }
        guard let code = value("code"), !code.isEmpty else { throw Failure.token }
        return try await exchange(request.client, ["grant_type": "authorization_code", "code": code,
                                                   "redirect_uri": request.redirect.absoluteString, "code_verifier": request.verifier],
                                  protocolClasses: protocolClasses)
    }

    public static func refresh(_ grant: Grant, protocolClasses: [AnyClass]? = nil) async throws -> Grant {
        guard let refreshToken = grant.refreshToken else { throw PhoneMCPClient.Failure.authentication }
        return try await exchange(grant, ["grant_type": "refresh_token", "refresh_token": refreshToken], protocolClasses: protocolClasses)
    }

    private static func exchange(_ client: Grant, _ fields: [String: String], protocolClasses: [AnyClass]?) async throws -> Grant {
        var form = fields
        form["client_id"] = client.clientID; form["resource"] = client.resource
        var request = URLRequest(url: client.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        if let secret = client.clientSecret {
            if client.authMethod == "client_secret_basic" {
                let pair = "\(formEncode(client.clientID)):\(formEncode(secret))"
                request.setValue("Basic \(Data(pair.utf8).base64EncodedString())", forHTTPHeaderField: "Authorization")
            } else { form["client_secret"] = secret }
        }
        request.httpBody = Data(form.sorted { $0.key < $1.key }.map { "\($0.key)=\(formEncode($0.value))" }.joined(separator: "&").utf8)
        let reply: [String: PhoneToolJSON]
        do { reply = try await HTTP(protocolClasses: protocolClasses).json(request) }
        catch let HTTP.Status.failed(code, _) where [400, 401].contains(code) { throw PhoneMCPClient.Failure.authentication }
        guard let access = reply["access_token"]?.stringValue, !access.isEmpty, access.utf8.count <= 8192,
              reply["token_type"]?.stringValue?.lowercased() == "bearer" else { throw Failure.token }
        var grant = client
        grant.accessToken = access
        grant.refreshToken = reply["refresh_token"]?.stringValue ?? client.refreshToken
        grant.expiresAt = reply["expires_in"].flatMap { if case let .number(seconds) = $0 { Date().addingTimeInterval(seconds) } else { nil } }
        return grant
    }

    static func resourceMetadata(in challenge: String) -> URL? {
        guard let range = challenge.range(of: #"resource_metadata="([^"]+)""#, options: .regularExpression) else { return nil }
        return URL(string: String(challenge[range].dropFirst(19).dropLast()))
    }
    private static func secure(_ url: URL) -> Bool {
        url.scheme == "https" && !(url.host ?? "").isEmpty && url.user == nil && url.password == nil && url.fragment == nil
    }
    private static func strings(_ value: PhoneToolJSON?) -> [String]? {
        guard case let .array(items)? = value else { return nil }
        return items.compactMap(\.stringValue)
    }
    private static func random(_ count: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        _ = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
        return Data(bytes).base64URL
    }
    private static func formEncode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) ?? ""
    }

    private struct HTTP {
        enum Status: Error { case failed(Int, [String: PhoneToolJSON]?) }
        let protocolClasses: [AnyClass]?
        func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
            var request = request
            request.timeoutInterval = 30
            if request.value(forHTTPHeaderField: "Accept") == nil { request.setValue("application/json", forHTTPHeaderField: "Accept") }
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = protocolClasses; config.httpCookieStorage = nil; config.urlCredentialStorage = nil
            let session = URLSession(configuration: config, delegate: PhoneMCPRedirectPolicy(), delegateQueue: nil)
            defer { session.invalidateAndCancel() }
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, data.count <= 256 * 1024 else { throw PhoneMCPClient.Failure.limit }
            return (data, http)
        }
        func json(_ request: URLRequest) async throws -> [String: PhoneToolJSON] {
            let (data, response) = try await send(request)
            let object = try? JSONDecoder().decode([String: PhoneToolJSON].self, from: data)
            guard (200..<300).contains(response.statusCode) else { throw Status.failed(response.statusCode, object) }
            guard let object else { throw PhoneMCPClient.Failure.response }
            return object
        }
    }
}

private extension Data {
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
private extension String {
    func trimmingSuffix(_ suffix: String) -> String { hasSuffix(suffix) ? String(dropLast(suffix.count)) : self }
}
