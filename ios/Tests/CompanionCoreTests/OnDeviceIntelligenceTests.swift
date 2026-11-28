import XCTest
@testable import CompanionCore

private struct FakeModel: OnDeviceLanguageModel {
    var availabilityValue: OnDeviceAvailability = .available(contextSize: 8192)
    var delay: Duration = .zero
    var reply = "  done  "
    let seen = Recorder()

    final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        private var _requests: [(String, String, Int)] = []
        var requests: [(String, String, Int)] { lock.withLock { _requests } }
        func add(_ value: (String, String, Int)) { lock.withLock { _requests.append(value) } }
    }

    func availability() async -> OnDeviceAvailability { availabilityValue }

    func respond(instructions: String, prompt: String, maxTokens: Int) async throws -> String {
        seen.add((instructions, prompt, maxTokens))
        if delay > .zero { try await Task.sleep(for: delay) }
        return reply
    }
}

final class OnDeviceIntelligenceTests: XCTestCase {
    func testShortConversationKeepsEverything() {
        let request = OnDeviceBudget.shape(
            instructions: "Be brief.",
            transcript: [.init(role: .user, text: "hi"), .init(role: .assistant, text: "hello")],
            text: "User: next\n\nAssistant:"
        )
        XCTAssertEqual(request.instructions, "Be brief.")
        XCTAssertEqual(request.dropped, 0)
        XCTAssertEqual(request.maxTokens, 1500)
        XCTAssertTrue(request.prompt.hasPrefix("Here is our conversation so far:\n\nUser: hi\n\nAssistant: hello\n\n"))
        XCTAssertTrue(request.prompt.hasSuffix("User: next\n\nAssistant:"))
    }

    func testOldestTurnsAreDroppedToFitTheBudget() {
        let big = String(repeating: "a", count: 4 * 2000)
        let transcript = (0..<5).map { OnDeviceTurn(role: $0.isMultiple(of: 2) ? .user : .assistant, text: "\($0)" + big) }
        let request = OnDeviceBudget.shape(instructions: "", transcript: transcript, text: "latest")
        XCTAssertEqual(request.dropped, 3)
        XCTAssertFalse(request.prompt.contains("User: 0"))
        XCTAssertTrue(request.prompt.contains("User: 4"))
        XCTAssertTrue(request.prompt.contains("Assistant: 3"))
        XCTAssertLessThanOrEqual(OnDeviceBudget.estimateTokens(request.prompt), OnDeviceBudget.inputTokens)
    }

    func testLatestTextAlwaysGoesInAndIsClipped() {
        let huge = String(repeating: "b", count: 4 * 10_000)
        let request = OnDeviceBudget.shape(instructions: "", transcript: [.init(role: .user, text: "old")], text: huge)
        XCTAssertEqual(request.dropped, 1)
        XCTAssertTrue(request.prompt.hasSuffix("…"))
        XCTAssertLessThanOrEqual(OnDeviceBudget.estimateTokens(request.prompt), OnDeviceBudget.inputTokens)
    }

    func testInstructionsGetAtMostHalfTheBudget() {
        let request = OnDeviceBudget.shape(instructions: String(repeating: "c", count: 4 * 5000), transcript: [], text: "x")
        XCTAssertLessThanOrEqual(OnDeviceBudget.estimateTokens(request.instructions), 3000)
    }

    func testInputBudgetFollowsContextSize() {
        XCTAssertEqual(OnDeviceBudget.inputBudget(contextSize: 0), 6000)
        XCTAssertEqual(OnDeviceBudget.inputBudget(contextSize: 8192), 6000)
        XCTAssertEqual(OnDeviceBudget.inputBudget(contextSize: 4096), 2396)
        XCTAssertEqual(OnDeviceBudget.inputBudget(contextSize: 1000), 1000)
    }

    func testRewriteUsesOnlyTheDraft() async throws {
        let model = FakeModel()
        let service = OnDeviceIntelligence(model: model)
        let result = try await service.run(.rewrite(draft: "fix this pls"), transcript: [.init(role: .user, text: "secret context")])
        XCTAssertEqual(result, "done")
        XCTAssertEqual(model.seen.requests.count, 1)
        XCTAssertFalse(model.seen.requests[0].1.contains("secret context"))
        XCTAssertTrue(model.seen.requests[0].1.contains("fix this pls"))
    }

    func testUnavailableModelIsNotCalled() async {
        let model = FakeModel(availabilityValue: .unavailable(.notEnabled))
        let service = OnDeviceIntelligence(model: model)
        do {
            _ = try await service.run(.summarize, transcript: [.init(role: .user, text: "hi")])
            XCTFail("expected unavailable")
        } catch {
            XCTAssertEqual(error as? OnDeviceError, .unavailable(.notEnabled))
        }
        XCTAssertTrue(model.seen.requests.isEmpty)
    }

    func testEmptyInputsAreRejected() async {
        let service = OnDeviceIntelligence(model: FakeModel())
        for action in [OnDeviceAction.rewrite(draft: "  "), .summarize, .draftReply, .translate(text: "", language: "French")] {
            do {
                _ = try await service.run(action, transcript: [])
                XCTFail("expected empty input for \(action)")
            } catch {
                XCTAssertEqual(error as? OnDeviceError, .emptyInput)
            }
        }
    }

    func testSlowModelTimesOut() async {
        let service = OnDeviceIntelligence(model: FakeModel(delay: .seconds(5)), timeout: .milliseconds(50))
        do {
            _ = try await service.respond(instructions: "", prompt: "x")
            XCTFail("expected timeout")
        } catch {
            XCTAssertEqual(error as? OnDeviceError, .timedOut)
        }
    }
}
