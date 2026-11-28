import Foundation
import XCTest
@testable import CompanionCore

private final class FeedbackRequestStub: URLProtocol {
    static var requests: [(path: String, contentType: String?, body: Data)] = []
    static var feedbackStatus = 200
    static var feedbackBody = Data(#"{"ok":true,"id":"fb-1"}"#.utf8)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let path = request.url?.path ?? ""
        Self.requests.append((path, request.value(forHTTPHeaderField: "Content-Type"), Self.readBody(from: request) ?? Data()))
        let isUpload = path.hasSuffix("/upload")
        let status = isUpload ? 200 : Self.feedbackStatus
        let body = isUpload
            ? Data(#"{"url":"https://files.example/\#(Self.requests.count).bin","name":"f","size":3,"mimeType":"x"}"#.utf8)
            : Self.feedbackBody
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count >= 0 else { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class FeedbackTests: XCTestCase {
    private let info = FeedbackAppInfo(version: "1.2.0", build: "45", osVersion: "26.1", deviceModel: "iPhone17,1", releaseRing: "testflight", locale: "en-US")
    private var session: URLSession!

    override func setUp() {
        super.setUp()
        FeedbackRequestStub.requests = []
        FeedbackRequestStub.feedbackStatus = 200
        FeedbackRequestStub.feedbackBody = Data(#"{"ok":true,"id":"fb-1"}"#.utf8)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FeedbackRequestStub.self]
        session = URLSession(configuration: configuration)
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        super.tearDown()
    }

    func testValidationRejectsWhatTheFormMustNotSend() {
        XCTAssertThrowsError(try Feedback.validated(FeedbackReport(kind: .bug, description: "  "))) { error in
            XCTAssertEqual(error as? FeedbackError, .tooShort)
        }
        XCTAssertThrowsError(try Feedback.validated(FeedbackReport(kind: .idea, description: "Hello", email: "nope"))) { error in
            XCTAssertEqual(error as? FeedbackError, .invalidEmail)
        }
        XCTAssertEqual(try Feedback.validated(FeedbackReport(kind: .idea, description: " Hi there ", email: " Pat@Example.com ")).email, "pat@example.com")
    }

    func testMessageMasksSecretsAndCarriesTheAppFacts() {
        let message = Feedback.message(for: "My key is sk-abcdefghijklmnopqrstuvwxyz123456", info: info)
        XCTAssertFalse(message.contains("sk-abcdefghijklmnopqrstuvwxyz123456"))
        XCTAssertTrue(message.contains("App: Atomic 1.2.0 (45) (iOS)"))
        XCTAssertTrue(message.contains("Release ring: testflight"))
        XCTAssertEqual(Feedback.title(for: "\n Chat froze \nmore"), "Chat froze")
    }

    func testPayloadPostsAsAtomic() {
        let body = Feedback.payload(FeedbackReport(kind: .idea, description: "Dark mode"), info: info, screenshotURL: nil, attachments: [])
        XCTAssertEqual(body["type"] as? String, "feature")
        XCTAssertEqual(body["platform"] as? String, "atomic")
        XCTAssertNil(body["reporter_email"])
        let context = body["client_context"] as? [String: String]
        XCTAssertEqual(context?["client"], "atomic-ios")
        XCTAssertEqual(context?["release_ring"], "testflight")
    }

    func testSubmitUploadsAttachmentsThenPostsTheReport() async throws {
        let report = FeedbackReport(kind: .bug, description: "Chat froze", screenshotPNG: Data([0x89, 0x50, 0x4E]), diagnostics: "token=supersecretvalue")
        let id = try await Feedback.submit(report, info: info, session: session)
        XCTAssertEqual(id, "fb-1")
        let paths = FeedbackRequestStub.requests.map(\.path)
        XCTAssertEqual(paths, ["/api/feedback/upload", "/api/feedback/upload", "/api/feedback"])
        XCTAssertTrue(FeedbackRequestStub.requests[0].contentType?.hasPrefix("multipart/form-data; boundary=") == true)
        let diagnostics = String(decoding: FeedbackRequestStub.requests[1].body, as: UTF8.self)
        XCTAssertFalse(diagnostics.contains("supersecretvalue"))
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: FeedbackRequestStub.requests[2].body) as? [String: Any])
        XCTAssertEqual(json["type"] as? String, "bug")
        XCTAssertEqual(json["screenshot_url"] as? String, "https://files.example/1.bin")
        XCTAssertEqual((json["attachments"] as? [[String: Any]])?.count, 1)
    }

    func testSubmitShowsTheServiceError() async {
        FeedbackRequestStub.feedbackStatus = 429
        FeedbackRequestStub.feedbackBody = Data(#"{"error":"Too many reports from this network."}"#.utf8)
        do {
            _ = try await Feedback.submit(FeedbackReport(kind: .idea, description: "Again"), info: info, session: session)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? FeedbackError, .service("Too many reports from this network."))
            XCTAssertEqual(FeedbackRequestStub.requests.count, 1)
        }
    }
}
