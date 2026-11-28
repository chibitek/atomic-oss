import XCTest
@testable import CompanionCore

final class StreamUpdateBatcherTests: XCTestCase {
    @MainActor
    func testBurstPublishesOnceInOrderAndFlushDoesNotReplay() async throws {
        var batches: [[Int]] = []
        let delivered = expectation(description: "burst delivered")
        let batcher = StreamUpdateBatcher<Int> { values in
            batches.append(values)
            delivered.fulfill()
        }
        for value in 0..<100 { batcher.append(value) }
        XCTAssertTrue(batches.isEmpty)
        await fulfillment(of: [delivered], timeout: 2)
        XCTAssertEqual(batches, [Array(0..<100)])
        batcher.flush()
        XCTAssertEqual(batches.count, 1)
    }

    @MainActor
    func testFlushBeforeCompletionAndCancelBeforeReplacement() async throws {
        var batches: [[String]] = []
        let batcher = StreamUpdateBatcher<String> { batches.append($0) }
        batcher.append("partial")
        batcher.flush()
        XCTAssertEqual(batches, [["partial"]])
        batcher.append("old connection")
        batcher.cancel()
        batcher.append("new connection")
        batcher.flush()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(batches, [["partial"], ["new connection"]])
    }

    @MainActor
    func testPendingFramesAreBounded() {
        var sizes: [Int] = []
        let batcher = StreamUpdateBatcher<Int> { sizes.append($0.count) }
        for value in 0..<300 { batcher.append(value) }
        batcher.flush()
        XCTAssertEqual(sizes, [256, 44])
    }

    @MainActor
    func testDeltasKeepThreadsReasoningAndResumeCursorInOrder() async throws {
        var state = CompanionState()
        state.resetCursor("stream:0")
        var publications = 0
        let batcher = StreamUpdateBatcher<StreamFrame> { frames in
            var next = state
            for frame in frames {
                next.apply(frame)
                next.advance(to: frame.seq)
            }
            state = next
            publications += 1
        }
        for (index, entry) in [("a", "Hello", "assistant_text"),
                               ("b", "Thinking", "reasoning_text"),
                               ("a", " world", "assistant_text")].enumerated() {
            batcher.append(StreamFrame(frame: .runtime(RuntimeEvent(
                type: "content.delta", threadId: entry.0, delta: entry.1, streamKind: entry.2
            )), seq: index + 1))
        }
        XCTAssertEqual(state.cursor, "stream:0", "Never acknowledge buffered text before applying it")
        batcher.flush()
        XCTAssertEqual(publications, 1)
        XCTAssertEqual(state.streaming["a"], "Hello world")
        XCTAssertEqual(state.reasoning["b"], "Thinking")
        XCTAssertEqual(state.cursor, "stream:3")
        state.apply(.runtime(RuntimeEvent(type: "turn.completed", threadId: "a")))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertNil(state.streaming["a"], "No delayed text may resurrect a completed turn")
        XCTAssertEqual(state.reasoning["b"], "Thinking")
    }

    /// The live stream batches every runtime event, not only text deltas: a
    /// working bot interleaves item and usage updates between its deltas, and
    /// the batch must land exactly where applying them one by one would.
    @MainActor
    func testMixedRuntimeBurstMatchesApplyingEachFrame() {
        let events: [RuntimeEvent] = [
            RuntimeEvent(type: "turn.started", threadId: "a"),
            RuntimeEvent(type: "item.started", threadId: "a"),
            RuntimeEvent(type: "content.delta", threadId: "a", delta: "Hel", streamKind: "assistant_text"),
            RuntimeEvent(type: "item.updated", threadId: "b"),
            RuntimeEvent(type: "content.delta", threadId: "a", delta: "lo", streamKind: "assistant_text"),
            RuntimeEvent(type: "thread.token-usage.updated", threadId: "a"),
            RuntimeEvent(type: "content.delta", threadId: "b", delta: "Hi", streamKind: "assistant_text"),
            RuntimeEvent(type: "turn.completed", threadId: "b"),
        ]
        let frames = events.enumerated().map { StreamFrame(frame: .runtime($0.element), seq: $0.offset + 1) }
        var oneByOne = CompanionState()
        oneByOne.resetCursor("stream:0")
        for frame in frames { oneByOne.apply(frame); oneByOne.advance(to: frame.seq) }

        var batched = CompanionState()
        batched.resetCursor("stream:0")
        var publications = 0
        let batcher = StreamUpdateBatcher<StreamFrame> { frames in
            var next = batched
            for frame in frames { next.apply(frame); next.advance(to: frame.seq) }
            batched = next
            publications += 1
        }
        frames.forEach(batcher.append)
        batcher.flush()
        XCTAssertEqual(publications, 1)
        XCTAssertEqual(batched.streaming, oneByOne.streaming)
        XCTAssertEqual(batched.streaming["a"], "Hello")
        XCTAssertNil(batched.streaming["b"])
        XCTAssertEqual(batched.cursor, oneByOne.cursor)
        XCTAssertEqual(batched.cursor, "stream:8")
    }
    @MainActor
    func testFramesBufferedDuringSnapshotFetchRejectTheStaleSnapshot() {
        var state = CompanionState()
        state.resetCursor("stream:0")
        let batcher = StreamUpdateBatcher<StreamFrame> { frames in
            for frame in frames {
                state.apply(frame)
                state.advance(to: frame.seq)
            }
        }
        let snapshotCursor = state.cursor
        batcher.append(StreamFrame(frame: .runtime(RuntimeEvent(
            type: "content.delta", threadId: "a", delta: "Hello", streamKind: "assistant_text"
        )), seq: 1))
        // The snapshot returns before the 50 ms timer. Session flushes before
        // its cursor check, forcing a retry instead of replaying buffered text.
        batcher.flush()
        XCTAssertFalse(state.hydrate(Fleet(bots: [], groups: []), ifCursorMatches: snapshotCursor))
        XCTAssertEqual(state.streaming["a"], "Hello")
        XCTAssertEqual(state.cursor, "stream:1")
        batcher.flush()
        XCTAssertEqual(state.streaming["a"], "Hello")
    }

}
