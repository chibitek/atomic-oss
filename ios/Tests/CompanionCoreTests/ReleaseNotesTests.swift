import XCTest
@testable import CompanionCore

final class ReleaseNotesTests: XCTestCase {
    func testUpdatePolicyIncludesBuildOnlyChanges() {
        let old = WhatsNewPolicy.installedVersion(version: "1.0.1", build: "50")
        let current = WhatsNewPolicy.installedVersion(version: "1.0.1", build: "51")
        XCTAssertTrue(WhatsNewPolicy.shouldPresent(current: current, lastSeen: old, hasUsedApp: true))
        XCTAssertFalse(WhatsNewPolicy.shouldPresent(current: current, lastSeen: current, hasUsedApp: true))
        XCTAssertFalse(WhatsNewPolicy.shouldPresent(current: current, lastSeen: nil, hasUsedApp: false))
        XCTAssertTrue(WhatsNewPolicy.shouldPresent(current: current, lastSeen: nil, hasUsedApp: true))
        XCTAssertTrue(WhatsNewPolicy.shouldPresent(current: "1.0.2 (51)", lastSeen: current, hasUsedApp: true))
    }

    func testSeenVersionPersistsAcrossInstances() throws {
        let suite = "WhatsNewTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let current = WhatsNewPolicy.installedVersion(version: "1.0.1", build: "51")
        defaults.set(current, forKey: WhatsNewPolicy.seenKey)
        let relaunched = try XCTUnwrap(UserDefaults(suiteName: suite))
        XCTAssertFalse(WhatsNewPolicy.shouldPresent(current: current,
            lastSeen: relaunched.string(forKey: WhatsNewPolicy.seenKey), hasUsedApp: true))
    }

    func testDecodesActualCanonicalNotesAndRejectsEmptyContent() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("src/lib/release-notes.json"))
        let notes = try JSONDecoder().decode([AppReleaseNotes].self, from: data)
        XCTAssertFalse(try XCTUnwrap(notes.first).isEmpty)
        let empty = try JSONDecoder().decode(AppReleaseNotes.self, from: Data(#"{"version":"0"}"#.utf8))
        XCTAssertTrue(empty.isEmpty)
    }
}
