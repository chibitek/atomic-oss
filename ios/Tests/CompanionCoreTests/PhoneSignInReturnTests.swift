import Foundation
import XCTest
@testable import CompanionCore

final class PhoneSignInReturnTests: XCTestCase {
    func testReturnPageLeadsBackToTheApp() async throws {
        let back = try await PhoneSignInReturn.open()
        defer { back.close() }
        XCTAssertEqual(back.redirect.host, "localhost")
        let url = URL(string: back.redirect.absoluteString + "?code=abc&state=xyz")!
        let (data, response) = try await URLSession(configuration: .ephemeral).data(from: url)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let page = String(decoding: data, as: UTF8.self)
        XCTAssertTrue(page.contains("chibi://mcp-oauth"))
        XCTAssertFalse(page.contains("abc"), "nothing from the address is written into the page")
        let other = URL(string: "http://localhost:\(back.redirect.port!)/")!
        let (_, refused) = try await URLSession(configuration: .ephemeral).data(from: other)
        XCTAssertEqual((refused as? HTTPURLResponse)?.statusCode, 404)
    }

    func testClosedPageIsGone() async throws {
        let back = try await PhoneSignInReturn.open()
        back.close()
        try await Task.sleep(for: .milliseconds(200))
        do {
            _ = try await URLSession(configuration: .ephemeral).data(from: URL(string: back.redirect.absoluteString + "?code=a")!)
            XCTFail("still answering")
        } catch {}
    }
}
