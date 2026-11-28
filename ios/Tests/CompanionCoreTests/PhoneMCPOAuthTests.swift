import Foundation
import XCTest
@testable import CompanionCore

private final class OAuthStub: URLProtocol {
    static var handler: ((URLRequest, String) throws -> (Int, [String: String], Any?))?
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
        do {
            let (status, headers, reply) = try Self.handler!(request, String(decoding: data, as: UTF8.self))
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try reply.map { try JSONSerialization.data(withJSONObject: $0) } ?? Data())
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}

final class PhoneMCPOAuthTests: XCTestCase {
    private let endpoint = URL(string: "https://mcp.example.com/mcp")!
    private var registered: String?

    private func server(registration: (Int, Any)? = nil) {
        OAuthStub.handler = { [unowned self] request, body in
            switch (request.httpMethod ?? "GET", request.url!.path) {
            case ("POST", "/mcp"):
                return (401, ["WWW-Authenticate": #"Bearer resource_metadata="https://mcp.example.com/meta/resource""#], ["error": "unauthorized"])
            case ("GET", "/meta/resource"):
                return (200, [:], ["resource": "https://mcp.example.com", "authorization_servers": ["https://auth.example.com"], "scopes_supported": ["read", "write"]])
            case ("GET", "/.well-known/oauth-authorization-server"):
                return (200, [:], ["issuer": "https://auth.example.com", "authorization_endpoint": "https://auth.example.com/authorize",
                                   "token_endpoint": "https://auth.example.com/token", "registration_endpoint": "https://auth.example.com/register",
                                   "token_endpoint_auth_methods_supported": ["client_secret_post"], "code_challenge_methods_supported": ["S256"]])
            case ("POST", "/register"):
                self.registered = body
                if let registration { return (registration.0, [:], registration.1) }
                return (201, [:], ["client_id": "phone-client", "client_secret": "phone-secret", "token_endpoint_auth_method": "client_secret_post"])
            case ("POST", "/token"):
                let form = Dictionary(uniqueKeysWithValues: body.split(separator: "&").map {
                    let pair = $0.split(separator: "=", maxSplits: 1).map { String($0).removingPercentEncoding! }
                    return (pair[0], pair.count > 1 ? pair[1] : "")
                })
                XCTAssertEqual(form["client_id"], "phone-client")
                XCTAssertEqual(form["client_secret"], "phone-secret")
                XCTAssertEqual(form["resource"], "https://mcp.example.com")
                if form["grant_type"] == "refresh_token" {
                    XCTAssertEqual(form["refresh_token"], "refresh-1")
                    return (200, [:], ["access_token": "access-2", "token_type": "bearer", "expires_in": 3600, "refresh_token": "refresh-2"])
                }
                XCTAssertEqual(form["grant_type"], "authorization_code")
                XCTAssertEqual(form["code"], "the-code")
                XCTAssertEqual(form["redirect_uri"], "chibi://mcp-oauth")
                XCTAssertEqual(form["code_verifier"]?.count, 43)
                return (200, [:], ["access_token": "access-1", "token_type": "Bearer", "expires_in": 3600, "refresh_token": "refresh-1"])
            default:
                return (404, [:], nil)
            }
        }
    }

    func testDiscoveryRegistrationPKCEExchangeAndRefresh() async throws {
        server()
        let request = try await PhoneMCPOAuth.begin(endpoint: endpoint, protocolClasses: [OAuthStub.self])
        XCTAssertTrue(registered?.contains("chibi:\\/\\/mcp-oauth") == true || registered?.contains("chibi://mcp-oauth") == true)
        let query = Dictionary(uniqueKeysWithValues: URLComponents(url: request.url, resolvingAgainstBaseURL: false)!.queryItems!.map { ($0.name, $0.value!) })
        XCTAssertEqual(request.url.host, "auth.example.com")
        XCTAssertEqual(query["client_id"], "phone-client")
        XCTAssertEqual(query["code_challenge_method"], "S256")
        XCTAssertEqual(query["resource"], "https://mcp.example.com")
        XCTAssertEqual(query["scope"], "read write")

        let callback = URL(string: "chibi://mcp-oauth?code=the-code&state=\(query["state"]!)")!
        let grant = try await PhoneMCPOAuth.finish(request, callback: callback, protocolClasses: [OAuthStub.self])
        XCTAssertEqual(grant.accessToken, "access-1")
        XCTAssertFalse(grant.expired())
        XCTAssertTrue(grant.expired(at: Date().addingTimeInterval(3600)))

        let refreshed = try await PhoneMCPOAuth.refresh(grant, protocolClasses: [OAuthStub.self])
        XCTAssertEqual(refreshed.accessToken, "access-2")
        XCTAssertEqual(refreshed.refreshToken, "refresh-2")
    }

    func testCallbackStateAndErrorsAreChecked() async throws {
        server()
        let request = try await PhoneMCPOAuth.begin(endpoint: endpoint, protocolClasses: [OAuthStub.self])
        let state = URLComponents(url: request.url, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "state" }!.value!
        do {
            _ = try await PhoneMCPOAuth.finish(request, callback: URL(string: "chibi://mcp-oauth?code=x&state=forged")!, protocolClasses: [OAuthStub.self])
            XCTFail("forged state accepted")
        } catch { XCTAssertEqual(error as? PhoneMCPOAuth.Failure, .state) }
        do {
            _ = try await PhoneMCPOAuth.finish(request, callback: URL(string: "chibi://mcp-oauth?error=access_denied&state=\(state)")!, protocolClasses: [OAuthStub.self])
            XCTFail("denial accepted")
        } catch { XCTAssertEqual(error as? PhoneMCPOAuth.Failure, .denied("access_denied")) }
    }

    func testRefusedRegistrationExplainsWhy() async {
        server(registration: (403, ["error": "invalid_redirect_uri", "error_description": "Redirect not approved"]))
        do {
            _ = try await PhoneMCPOAuth.begin(endpoint: endpoint, protocolClasses: [OAuthStub.self])
            XCTFail("refused registration accepted")
        } catch { XCTAssertEqual(error as? PhoneMCPOAuth.Failure, .registration("Redirect not approved")) }
    }

    func testChallengeParsing() {
        XCTAssertEqual(PhoneMCPOAuth.resourceMetadata(in: #"Bearer realm="x", resource_metadata="https://a.example/m""#)?.absoluteString, "https://a.example/m")
        XCTAssertNil(PhoneMCPOAuth.resourceMetadata(in: "Bearer"))
    }
}
