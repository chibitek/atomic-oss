import Foundation
import XCTest
@testable import CompanionCore

private final class PhoneMCPProtocol: URLProtocol {
    static var handler: ((URLRequest, [String: Any]) throws -> (Int, [String: String], Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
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
            let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
            let (status, headers, reply) = try Self.handler!(request, body)
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: reply)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}

final class PhoneMCPTests: XCTestCase {
    func testInitializationPaginationAndStreamingCall() async throws {
        var methods: [String] = []
        PhoneMCPProtocol.handler = { request, body in
            let method = body["method"] as! String
            methods.append(method)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test-only")
            XCTAssertEqual(request.value(forHTTPHeaderField: "MCP-Protocol-Version"), "2025-06-18")
            var headers = ["Content-Type": "application/json", "Mcp-Session-Id": "session-1"]
            if method != "initialize" { XCTAssertEqual(request.value(forHTTPHeaderField: "Mcp-Session-Id"), "session-1") }
            let result: [String: Any]
            switch method {
            case "initialize": result = ["protocolVersion": "2025-06-18", "capabilities": ["tools": [:]]]
            case "notifications/initialized": return (202, headers, Data())
            case "tools/list":
                let params = body["params"] as! [String: Any]
                result = params["cursor"] == nil ? ["tools": [["name": "read", "inputSchema": ["type": "object"]]], "nextCursor": "next"] : ["tools": []]
            default:
                XCTAssertEqual(method, "tools/call")
                headers["Content-Type"] = "text/event-stream"
                let json = try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": body["id"]!, "result": ["content": [["type": "text", "text": "read result"]]]])
                // A notification and an event with no trailing newline must both be handled.
                return (200, headers, Data(("data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}\n\ndata: " + String(decoding: json, as: UTF8.self)).utf8))
            }
            return (200, headers, try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": body["id"]!, "result": result]))
        }
        let client = try PhoneMCPClient(endpoint: URL(string: "https://example.com/mcp")!, token: "test-only", protocolClasses: [PhoneMCPProtocol.self])
        let tools = try await client.tools()
        XCTAssertEqual(tools.map(\.name), ["read"])
        let result = try await client.call("read", arguments: [:])
        XCTAssertTrue(result.contains("read result"))
        XCTAssertEqual(methods, ["initialize", "notifications/initialized", "tools/list", "tools/list", "tools/call"])
    }

    func testAServerWithManyToolsLoads() async throws {
        PhoneMCPProtocol.handler = { _, body in
            let headers = ["Content-Type": "application/json"]
            guard let id = body["id"] else { return (202, headers, Data()) }
            let result: [String: Any] = body["method"] as? String == "initialize" ? ["protocolVersion": "2025-06-18"]
                : ["tools": (0..<200).map { ["name": "tool_\($0)", "inputSchema": ["type": "object"]] as [String: Any] }]
            return (200, headers, try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id, "result": result]))
        }
        let client = try PhoneMCPClient(endpoint: URL(string: "https://example.com/mcp")!, protocolClasses: [PhoneMCPProtocol.self])
        let tools = try await client.tools()
        XCTAssertEqual(tools.count, 200)
    }

    func testAuthenticationFailureIsSafeAndDoesNotRetry() async throws {
        var calls = 0
        PhoneMCPProtocol.handler = { _, _ in
            calls += 1
            return (401, ["Content-Type": "application/json"], Data("private server detail".utf8))
        }
        let client = try PhoneMCPClient(endpoint: URL(string: "https://example.com/mcp")!, protocolClasses: [PhoneMCPProtocol.self])
        do { _ = try await client.tools(); XCTFail("Must fail") }
        catch PhoneMCPClient.Failure.authentication {} catch { XCTFail("Unexpected error") }
        XCTAssertEqual(calls, 1)
    }

    func testAddressAndResponseValidation() throws {
        for address in ["http://example.com/mcp", "https://user:pass@example.com/mcp", "https://example.com/mcp?token=secret", "https://example.com/mcp#fragment"] {
            XCTAssertThrowsError(try PhoneMCPClient(endpoint: URL(string: address)!))
        }
        XCTAssertThrowsError(try PhoneMCPClient(endpoint: URL(string: "https://example.com/mcp")!, token: "bad\nheader"))
        XCTAssertNil(try PhoneMCPClient.result(Data(#"{"jsonrpc":"2.0","id":"other","result":{}}"#.utf8), id: "request"))
        XCTAssertThrowsError(try PhoneMCPClient.result(Data(#"{"jsonrpc":"2.0","id":"request","error":{"message":"private"}}"#.utf8), id: "request"))
        XCTAssertThrowsError(try PhoneMCPClient.result(Data(#"{"id":"request","result":{}}"#.utf8), id: "request"))
    }
}
