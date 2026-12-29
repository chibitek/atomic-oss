import Foundation
import XCTest
@testable import CompanionCore

/// Asks every service in the catalog whether it lets this iPhone sign in, using the app's own
/// sign-in code up to the page a person would see. No account is used.
///   ATOMIC_LIVE_CONNECTORS=1 swift test --filter PhoneConnectorLiveTests
final class PhoneConnectorLiveTests: XCTestCase {
    func testServicesAcceptTheIPhone() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["ATOMIC_LIVE_CONNECTORS"] == "1", "contacts every service")
        let results = await withTaskGroup(of: (String, String).self) { group in
            for connector in PhoneConnector.catalog { group.addTask { (connector.id, await Self.check(connector)) } }
            return await group.reduce(into: [(String, String)]()) { $0.append($1) }
        }
        for (id, result) in results.sorted(by: { $0.0 < $1.0 }) { print("connector \(id): \(result)") }
        let refused = results.filter { !$0.1.hasPrefix("ok") }.map(\.0).sorted()
        XCTAssertEqual(refused, [], "add these to shared/phone-connectors.ts")
    }

    private static func check(_ connector: PhoneConnector) async -> String {
        guard connector.signsIn else {
            do { return "ok, \(try await PhoneMCPClient(endpoint: connector.endpoint).tools().count) tools" }
            catch { return "refused: \(error)" }
        }
        do {
            let page = try await PhoneMCPOAuth.begin(endpoint: connector.endpoint, redirect: URL(string: "http://localhost:49817/oauth/callback")!).url
            let (data, response) = try await URLSession(configuration: .ephemeral).data(from: page)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            let text = String(decoding: data.prefix(200_000), as: UTF8.self).lowercased()
            let complaint = ["invalid_redirect", "redirect_uri_mismatch", "invalid_client", "invalid_request"].first(where: text.contains)
            // Many sign-in pages refuse anything but a browser, which says nothing about the iPhone.
            return complaint.map { "refused: \($0) (\(code))" } ?? (code == 400 ? "refused: 400 \(text.prefix(160))" : "ok, page \(code) at \(response.url?.host ?? "")")
        } catch let error as URLError where error.failingURL?.host == "localhost" {
            return "refused: sent straight back, \(error.failingURL!.absoluteString.prefix(200))"
        } catch { return "refused: \(error.localizedDescription)" }
    }
}
