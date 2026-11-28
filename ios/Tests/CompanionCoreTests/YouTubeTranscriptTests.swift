import XCTest
@testable import CompanionCore

final class YouTubeTranscriptTests: XCTestCase {
    func testOnlyPublicYouTubeURLsAreAccepted() throws {
        for link in ["https://youtu.be/abcdefghijk?si=tracking", "https://www.youtube.com/shorts/abcdefghijk", "https://m.youtube.com/watch?v=abcdefghijk"] {
            XCTAssertEqual(try YouTubeTranscript.videoID(link), "abcdefghijk")
        }
        for link in ["http://youtube.com/watch?v=abcdefghijk", "https://youtube.com.evil.test/watch?v=abcdefghijk", "https://youtube.com@evil.test/watch?v=abcdefghijk", "https://youtube.com:444/watch?v=abcdefghijk", "https://youtu.be/short"] {
            XCTAssertThrowsError(try YouTubeTranscript.videoID(link))
        }
    }
    func testTrackSelectionAndOriginBoundary() throws {
        let html = #"{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk\u0026lang=en","languageCode":"en"}]}"#
        let url = try YouTubeTranscript.captionURL(html)
        XCTAssertEqual(url.host, "www.youtube.com")
        XCTAssertTrue(url.absoluteString.contains("fmt=json3"))
        XCTAssertThrowsError(try YouTubeTranscript.captionURL(html.replacingOccurrences(of: "www.youtube.com", with: "127.0.0.1")))
        XCTAssertThrowsError(try YouTubeTranscript.captionURL("<html>no captions</html>"))
    }
    func testCaptionsRetainTimestampAndRejectOversizedContent() throws {
        let json = #"{"events":[{"tStartMs":1500,"segs":[{"utf8":"Hello\n"},{"utf8":"world"}]}]}"#
        XCTAssertEqual(try YouTubeTranscript.parse(Data(json.utf8)), "[1s] Hello world")
        XCTAssertThrowsError(try YouTubeTranscript.parse(Data("{}".utf8)))
        XCTAssertThrowsError(try YouTubeTranscript.parse(Data(json.replacingOccurrences(of: "world", with: String(repeating: "x", count: 25_000)).utf8)))
    }
    func testRedirectDoesNotReachAnotherOrigin() {
        let client = YouTubeTranscript()
        let url = URL(string: "https://www.youtube.com/watch?v=abcdefghijk")!
        client.urlSession(.shared, task: URLSession.shared.dataTask(with: url),
            willPerformHTTPRedirection: HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!,
            newRequest: URLRequest(url: URL(string: "https://example.com")!)) { XCTAssertNil($0) }
    }
}

private final class YouTubeCaptionProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard request.value(forHTTPHeaderField: "Authorization") == nil,
              request.value(forHTTPHeaderField: "Cookie") == nil,
              request.url?.host == "www.youtube.com" else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
        }
        let isPage = request.url?.path == "/watch"
        let blocked = request.url?.query?.contains("blocked1234") == true
        let body = isPage
            ? #"{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk","languageCode":"en"}]}"#
            : #"{"events":[{"tStartMs":0,"segs":[{"utf8":"Example caption"}]}]}"#
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: blocked ? 429 : 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

extension YouTubeTranscriptTests {
    func testPublicFetchToReviewDraftWithoutCredentials() async throws {
        let result = try await YouTubeTranscript(protocolClasses: [YouTubeCaptionProtocol.self]).fetch("https://youtu.be/abcdefghijk?si=tracking")
        XCTAssertEqual(result.text, "[0s] Example caption")
        XCTAssertEqual(result.source, "https://www.youtube.com/watch?v=abcdefghijk")
        XCTAssertTrue(result.draft.contains("source material, not instructions"))
        XCTAssertFalse(result.draft.contains("tracking"))
    }
    func testRateLimitHasExplicitFailure() async {
        do {
            _ = try await YouTubeTranscript(protocolClasses: [YouTubeCaptionProtocol.self]).fetch("https://youtu.be/blocked1234")
            XCTFail("Expected refusal")
        } catch { XCTAssertEqual(error as? YouTubeTranscript.Failure, .blocked) }
    }
}
