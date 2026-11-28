import XCTest
@testable import CompanionCore

/// The phone's half of the Muse Code sign-in: the computer's answer decodes,
/// and only Meta's own device page with this flow's code is ever opened.
final class MuseCodeSignInTests: XCTestCase {
    private func signIn(_ url: String?, code: String? = "ABCD-EFGH", phase: String = "waiting") -> EngineSignIn {
        EngineSignIn(phase: phase, flowId: "flow-1", authorizationUrl: url, userCode: code, expiresAt: "2030-01-01T00:00:00.000Z")
    }

    func testDecodesTheComputersAnswer() throws {
        let json = """
        {"auth":{"phase":"waiting","flowId":"f1","authorizationUrl":"https://auth.meta.com/oauth/device/?code=ABCD-EFGH","userCode":"ABCD-EFGH","expiresAt":"2030-01-01T00:00:00.000Z"}}
        """
        let auth = try JSONDecoder().decode(EngineSignInResponse.self, from: Data(json.utf8)).auth
        XCTAssertTrue(auth.isWaiting)
        XCTAssertEqual(auth.safeUserCode, "ABCD-EFGH")
        XCTAssertEqual(auth.safeLink?.absoluteString, "https://auth.meta.com/oauth/device/?code=ABCD-EFGH")
    }

    func testOpensOnlyMetasDevicePage() {
        XCTAssertNotNil(signIn("https://auth.meta.com/oauth/device/").safeLink)
        XCTAssertNotNil(signIn("https://auth.meta.com/device").safeLink)
        for url in [
            "http://auth.meta.com/oauth/device/",
            "https://auth.meta.com.evil.test/oauth/device/",
            "https://evil.test/oauth/device/",
            "https://user@auth.meta.com/oauth/device/",
            "https://auth.meta.com:8443/oauth/device/",
            "https://auth.meta.com/oauth/device/?code=WXYZ-1234",
            "https://auth.meta.com/oauth/device/?code=ABCD-EFGH&next=https://evil.test",
            "https://auth.meta.com/oauth/device/#token",
            "https://auth.meta.com/login",
        ] {
            XCTAssertNil(signIn(url).safeLink, url)
        }
        XCTAssertNil(signIn("https://auth.meta.com/oauth/device/", code: "not a code").safeLink)
        XCTAssertNil(signIn(nil).safeLink)
    }

    func testMuseCodeBotWearsMetasLogo() {
        XCTAssertEqual(subscriptionProviderLogo("meta"), .official(asset: "ProviderLogoMeta"))
    }

    func testFrontierRowFollowsTheComputersMuseCodeEngine() throws {
        let entry = try XCTUnwrap(FrontierModelDefaults.all.first { $0.provider == "meta" })
        XCTAssertEqual(entry.driverKinds, ["museCode"])
        XCTAssertEqual(entry.model, "muse-wonder-1.0")
    }
}
