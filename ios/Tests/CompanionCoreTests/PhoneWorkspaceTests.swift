import Foundation
import XCTest
@testable import CompanionCore

final class PhoneWorkspaceTests: XCTestCase {
    func testBundledClassesUseDesktopCatalogAndLegacyExecutionIsPreserved() throws {
        let lookup = try XCTUnwrap(ModelClassLookup.bundled)
        XCTAssertNotNil(lookup.classOf(driverKind: "ollama", model: "kimi-k3:cloud"))
        var workspace = PhoneWorkspace()
        let cloud = workspace.create(model: "cloud", account: "a")
        XCTAssertTrue(cloud.usesCloud)
        let local = workspace.create()
        XCTAssertFalse(local.usesCloud)
        let restored = try JSONDecoder().decode(PhoneWorkspace.self, from: JSONEncoder().encode(workspace))
        XCTAssertTrue(try XCTUnwrap(restored.thread(cloud.id, account: "a")).usesCloud)
    }

    func testModelSwitchKeepsHistoryAndAccountOwnership() throws {
        var workspace = PhoneWorkspace()
        let original = workspace.create()
        workspace.append(.init(role: .user, text: "Continue this conversation"), to: original.id, account: nil)
        workspace.update(original.id, account: nil) { $0.draft = "Next question" }
        XCTAssertFalse(workspace.chooseModel("cloud", cloud: true, threadID: original.id, account: nil))
        XCTAssertTrue(workspace.chooseModel("cloud", cloud: true, threadID: original.id, account: "a"))
        XCTAssertTrue(workspace.chooseModel("apple", cloud: false, threadID: original.id, account: "a"))
        XCTAssertEqual(workspace.threads.count, 1)
        XCTAssertEqual(workspace.selectedID, original.id)
        let restored = try JSONDecoder().decode(PhoneWorkspace.self, from: JSONEncoder().encode(workspace))
        let thread = try XCTUnwrap(restored.thread(original.id, account: "a"))
        XCTAssertEqual(thread.log.messages.first?.text, "Continue this conversation")
        XCTAssertEqual(thread.draft, "Next question")
        XCTAssertFalse(thread.usesCloud)
        XCTAssertEqual(restored.state(account: "a").bots.first?.modelSelection.instanceId, "on-device")
        XCTAssertNil(restored.thread(original.id, account: nil))
        XCTAssertFalse(workspace.chooseModel("cloud", cloud: true, threadID: original.id, account: "b"))
    }

    func testThreadsProjectIntoTheExistingChatAndRemainIsolated() throws {
        var workspace = PhoneWorkspace()
        let local = workspace.create()
        workspace.append(.init(role: .user, text: "Private phone note"), to: local.id, account: nil)
        let cloud = workspace.create(model: "cloud-model", account: "account-a")
        workspace.append(.init(role: .user, text: "Cloud question"), to: cloud.id, account: "account-a")
        XCTAssertFalse(workspace.append(.init(role: .assistant, text: "Wrong account"), to: cloud.id, account: "account-b"))
        XCTAssertFalse(workspace.select(cloud.id, account: "account-b"))
        let state = workspace.state(account: "account-a")
        XCTAssertEqual(state.bots.first?.tasks?.count, 2)
        XCTAssertEqual(state.messages[local.id]?.first?.text, "Private phone note")
        XCTAssertEqual(state.messages[cloud.id]?.count, 1)
        XCTAssertNil(workspace.state(account: "account-b").messages[cloud.id])
        XCTAssertEqual(workspace.search("question", account: "account-a").first?.threadId, cloud.id)
        XCTAssertTrue(workspace.search("question", account: "account-b").isEmpty)
        XCTAssertEqual(workspace.search("phone", account: nil).first?.threadId, local.id)
    }

    func testMigrationIsIdempotentAndSurvivesSaveWithDraftAndModel() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = PhoneWorkspaceStore(url: directory.appendingPathComponent("workspace.json"))
        var workspace = try store.load()
        var old = SubscriptionHistorySnapshot()
        old.log.append(.init(role: .user, text: "Existing conversation"))
        old.draft = "Unsent text"
        old.model = "saved-model"
        workspace.importHistory(old, account: "account-a")
        try store.save(workspace)
        workspace = try store.load()
        workspace.importHistory(old, account: "account-a")
        XCTAssertEqual(workspace.threads.count, 1)
        XCTAssertEqual(workspace.threads.first?.draft, "Unsent text")
        XCTAssertEqual(workspace.threads.first?.model, "saved-model")
        XCTAssertEqual(workspace.threads.first?.log, old.log)
        try Data("broken".utf8).write(to: store.url)
        XCTAssertThrowsError(try store.load())
        XCTAssertEqual(try String(contentsOf: store.url, encoding: .utf8), "broken")
    }

    func testTranscriptIsOneChainSoUserMessagesAreNotAlternates() throws {
        var workspace = PhoneWorkspace()
        let thread = workspace.create()
        workspace.append(.init(role: .user, text: "First question"), to: thread.id, account: nil)
        workspace.append(.init(role: .assistant, text: "First answer"), to: thread.id, account: nil)
        workspace.append(.init(role: .user, text: "Second question"), to: thread.id, account: nil)
        let state = workspace.state(account: nil)
        let messages = try XCTUnwrap(state.messages[thread.id])
        XCTAssertNil(messages[0].parentId)
        XCTAssertEqual(messages[1].parentId, messages[0].id)
        XCTAssertEqual(messages[2].parentId, messages[1].id)
        XCTAssertEqual(state.versions(of: messages[0], inThread: thread.id).count, 1)
        XCTAssertEqual(state.versions(of: messages[2], inThread: thread.id).count, 1)
        XCTAssertEqual(state.visibleTranscript(forThread: thread.id).count, 3)
    }

    func testThreadTitleUsesTheFirstLineWithLinksReducedToTheirHost() {
        XCTAssertEqual(PhoneWorkspace.title(for: "https://www.example.com/a/very/long/path?query=1#frag"), "example.com")
        XCTAssertEqual(PhoneWorkspace.title(for: "Read https://example.com/post/42 please\nsecond line"), "Read example.com please")
        XCTAssertEqual(PhoneWorkspace.title(for: "Plain question"), "Plain question")
        XCTAssertNil(PhoneWorkspace.title(for: "   "))
        var workspace = PhoneWorkspace()
        let thread = workspace.create()
        workspace.append(.init(role: .user, text: "https://example.com/x"), to: thread.id, account: nil)
        XCTAssertEqual(workspace.threads.first?.title, "example.com")
    }

    func testFoldersAndDeletionRetainOtherThreads() throws {
        var workspace = PhoneWorkspace()
        let first = workspace.create()
        let second = workspace.create()
        let folder = try XCTUnwrap(workspace.createFolder(" Work "))
        workspace.update(first.id, account: nil) { $0.folderID = folder.id; $0.pinned = true }
        XCTAssertTrue(workspace.renameFolder(folder.id, to: "Projects"))
        XCTAssertEqual(workspace.state(account: nil).bots.first?.projects?.first?.name, "Projects")
        workspace.removeFolder(folder.id)
        XCTAssertNil(workspace.thread(first.id, account: nil)?.folderID)
        XCTAssertTrue(workspace.remove(second.id, account: nil))
        XCTAssertEqual(workspace.selectedID, first.id)
        XCTAssertEqual(workspace.threads.count, 1)
    }
    func testOneUnreadableThreadDoesNotHideTheOthers() throws {
        var workspace = PhoneWorkspace()
        let kept = workspace.create(title: "Kept")
        workspace.append(.init(role: .user, text: "Still here"), to: kept.id, account: nil)
        let damaged = workspace.create(title: "Damaged")
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(workspace)) as? [String: Any])
        var threads = try XCTUnwrap(json["threads"] as? [[String: Any]])
        threads[1]["createdAt"] = "not a number"
        threads.append(["id": 7])
        json["threads"] = threads
        let restored = try JSONDecoder().decode(PhoneWorkspace.self, from: JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(restored.threads.map(\.id), [kept.id])
        XCTAssertEqual(restored.threads.first?.log.messages.first?.text, "Still here")
        XCTAssertNil(restored.thread(damaged.id, account: nil))
        XCTAssertEqual(restored.selectedID, kept.id)
    }
}
