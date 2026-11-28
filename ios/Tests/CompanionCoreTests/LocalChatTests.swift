import XCTest
@testable import CompanionCore

final class LocalChatTests: XCTestCase {
    func testSharedTranscriptAdapterPreservesOnlyLocalMessageContent() {
        let date = Date(timeIntervalSince1970: 1234)
        let local = LocalChatMessage(id: "local", role: .assistant, text: "Local answer", createdAt: date)
        let rendered = local.transcriptMessage
        XCTAssertEqual(rendered.id, local.id)
        XCTAssertEqual(rendered.role, .bot)
        XCTAssertEqual(rendered.text, local.text)
        XCTAssertEqual(rendered.date, date)
        XCTAssertEqual(rendered.kind, .text)
        XCTAssertNil(rendered.tool)
        XCTAssertNil(rendered.secret)
    }

    func testAppendKeepsWritingOrderAndMapsToTurns() {
        var log = LocalChatLog()
        log.append(LocalChatMessage(role: .user, text: "hi"))
        log.append(LocalChatMessage(role: .assistant, text: "hello"))
        XCTAssertEqual(log.messages.map(\.text), ["hi", "hello"])
        XCTAssertEqual(log.turns, [
            OnDeviceTurn(role: .user, text: "hi"),
            OnDeviceTurn(role: .assistant, text: "hello"),
        ])
    }

    func testRemoveAllClearsMessages() {
        var log = LocalChatLog()
        log.append(LocalChatMessage(role: .user, text: "hi"))
        log.removeAll()
        XCTAssertTrue(log.messages.isEmpty)
    }

    func testStoreRoundTripsAndKeepsOrder() throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("local-chat.json")
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let store = LocalChatStore(url: url)
        XCTAssertEqual(store.load(), LocalChatLog())

        var log = LocalChatLog()
        log.append(LocalChatMessage(id: "1", role: .user, text: "hi", createdAt: Date(timeIntervalSince1970: 1)))
        log.append(LocalChatMessage(id: "2", role: .assistant, text: "hello", createdAt: Date(timeIntervalSince1970: 2)))
        try store.save(log)

        let loaded = LocalChatStore(url: url).load()
        XCTAssertEqual(loaded, log)
        XCTAssertEqual(loaded.messages.map(\.id), ["1", "2"])
    }

    func testCorruptFileLoadsEmpty() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("not json".utf8).write(to: url)
        XCTAssertEqual(LocalChatStore(url: url).load(), LocalChatLog())
    }

    /// A write failure (here: the parent "directory" is actually a plain
    /// file, so it can never be created) must throw rather than silently
    /// drop the conversation. Session.saveLocalChat relies on this to tell
    /// the person their message wasn't kept, instead of claiming success.
    func testSaveThrowsWhenItsDirectoryCannotBeCreated() throws {
        let blockerFile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data().write(to: blockerFile)
        defer { try? FileManager.default.removeItem(at: blockerFile) }
        let store = LocalChatStore(url: blockerFile.appendingPathComponent("local-chat.json"))
        XCTAssertThrowsError(try store.save(LocalChatLog()))
    }
}
