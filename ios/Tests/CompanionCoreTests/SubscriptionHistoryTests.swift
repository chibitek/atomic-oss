import XCTest
@testable import CompanionCore

final class SubscriptionHistoryTests: XCTestCase {
    func testRelaunchRestoresCloudHistoryDraftAndModelOnlyForSameAccount() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("cloud.json")
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let store = SubscriptionHistoryStore(url: url)
        var snapshot = SubscriptionHistorySnapshot()
        snapshot.log.append(.init(role: .user, text: "Cloud conversation"))
        snapshot.draft = "Unsent draft"
        snapshot.model = "chosen-model"
        let account = SubscriptionHistoryStore.accountScope(key: "first-account-key")
        try store.save(snapshot, account: account)
        XCTAssertEqual(try SubscriptionHistoryStore(url: url).load(account: account), snapshot)
        XCTAssertEqual(try store.load(account: SubscriptionHistoryStore.accountScope(key: "second-account-key")), SubscriptionHistorySnapshot())
        XCTAssertFalse(String(decoding: try Data(contentsOf: url), as: UTF8.self).contains("first-account-key"))
        try store.clear()
        XCTAssertEqual(try store.load(account: account), SubscriptionHistorySnapshot())
    }

    func testUnreadableHistoryDoesNotBecomeAnEmptySuccessfulLoad() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        let damaged = Data("damaged history".utf8)
        try damaged.write(to: url)
        XCTAssertThrowsError(try SubscriptionHistoryStore(url: url).load(account: "scope"))
        XCTAssertEqual(try Data(contentsOf: url), damaged)
    }
}
