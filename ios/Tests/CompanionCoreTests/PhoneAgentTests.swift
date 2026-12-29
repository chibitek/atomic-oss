import XCTest
@testable import CompanionCore

final class PhoneAgentTests: XCTestCase {
    func testListingDoesNotCallModelOrTools() async throws {
        let skill = try PhoneSkill(name: "review", instructions: "Review code.")
        let listing = try await PhoneAgent.run(question: "/SKILLS rev", skills: [skill], tools: [], model: { _ in
            XCTFail("Listing must work offline"); return ""
        }, execute: { _ in XCTFail("Listing must not execute"); return "" })
        XCTAssertTrue(listing.contains("- review"))
        XCTAssertNil(PhoneAgent.skillListing("/skills-extra", skills: [skill]))
        XCTAssertThrowsError(try PhoneAgent.selectedSkill("/skill missing", skills: [skill]))
        XCTAssertEqual(try PhoneAgent.selectedSkill("/skill review check this", skills: [skill])?.1, "check this")
    }

    func testGreetingIsSmallTalkAndPromptAsksForAFriendlyReply() async throws {
        for text in ["Hi", "hello!", "Hey there", "Good morning", "thanks", "How are you?"] {
            XCTAssertTrue(PhoneAgent.isSmallTalk(text), text)
        }
        for text in ["", "Hi, list my invoices", "What tools do you have?", "Create a task for tomorrow"] {
            XCTAssertFalse(PhoneAgent.isSmallTalk(text), text)
        }
        _ = try await PhoneAgent.run(question: "Hi", skills: [], tools: [], model: { prompt in
            XCTAssertTrue(prompt.contains("never list or describe your tools"))
            return "Hi! How can I help?"
        }, execute: { _ in XCTFail("A greeting must not execute a tool"); return "" })
    }

    func testOnlyExactAdvertisedCallsCanExecute() throws {
        let allowed: Set<String> = ["read"]
        XCTAssertNil(try PhoneAgent.call(from: "Example: {\"tool\":\"read\",\"arguments\":{}}", available: allowed))
        XCTAssertThrowsError(try PhoneAgent.call(from: #"{"tool":"delete","arguments":{}}"#, available: allowed))
        XCTAssertThrowsError(try PhoneAgent.call(from: #"{"tool":"read","arguments":{},"extra":true}"#, available: allowed))
        XCTAssertThrowsError(try PhoneAgent.call(from: #"{"tool":"read","arguments":"invalid"}"#, available: allowed))
        XCTAssertEqual(try PhoneAgent.call(from: #"{"tool":"read","arguments":{}}"#, available: allowed)?.tool, "read")
        XCTAssertThrowsError(try PhoneSkill(name: "review", instructions: "Read", files: ["../private": "text"]))
    }

    func testARequestAfterAFewWordsRunsAndIsNeverSaid() async throws {
        let words = "I'll check the full picture, not stale action items."
        let request = #"{"tool":"mcp_4","arguments":{"window_hours":24,"synthesize":true}}"#
        for answer in [words + request, words + " " + request, words + "\n\n" + request, "Let me look:\n```json\n" + request + "\n```"] {
            XCTAssertEqual(try PhoneAgent.call(from: answer, available: ["mcp_4"])?.tool, "mcp_4", answer)
            // While it arrives, no part of the request is ever shown or spoken.
            for length in 1...answer.count { XCTAssertFalse(PhoneAgent.prose(String(answer.prefix(length))).contains("{"), answer) }
        }
        XCTAssertEqual(PhoneAgent.prose(words + request), words)
        XCTAssertEqual(PhoneAgent.prose("Use {name} or {\"a\":1} here."), "Use {name} or {\"a\":1} here.")

        let tools = [PhoneAgentTool(id: "mcp_4", description: "Brief", schema: .object([:]))]
        var answers = [words + request, "Two things are new."], ran = 0
        let reply = try await PhoneAgent.run(question: "What is new?", skills: [], tools: tools, model: { _ in answers.removeFirst() }, execute: { _ in ran += 1; return "news" })
        XCTAssertEqual(ran, 1); XCTAssertEqual(reply, "Two things are new.")

        // A request inside a sentence does not run; the model is asked to send it properly.
        var prompts: [String] = []
        answers = ["I would send: " + request, "Nothing is new."]
        let second = try await PhoneAgent.run(question: "What is new?", skills: [], tools: tools, model: { prompts.append($0); return answers.removeFirst() }, execute: { _ in XCTFail(); return "" })
        XCTAssertEqual(second, "Nothing is new."); XCTAssertTrue(prompts[1].contains("Nothing ran"))
    }

    func testSavedRequestsAreLeftOutOfTheConversation() {
        let log = LocalChatLog.forModel([.init(role: .user, text: "Hi"), .init(role: .assistant, text: #"On it.{"tool":"a","arguments":{}}"#), .init(role: .assistant, text: #"{"tool":"a","arguments":{}}"#)])
        XCTAssertEqual(log.map(\.text), ["Hi", "On it."])
    }

    func testToolLoopPreservesDenialAndStopsAtBound() async throws {
        let tools = [PhoneAgentTool(id: "read", description: "Read", schema: .object([:]))]
        var calls = 0
        var prompts = 0
        let answer = try await PhoneAgent.run(question: "Read", skills: [], tools: tools, model: { prompt in
            prompts += 1
            if prompts == 1 { return #"{"tool":"read","arguments":{}}"# }
            XCTAssertTrue(prompt.contains("denied"))
            return "The call was denied."
        }, execute: { _ in calls += 1; return "denied" })
        XCTAssertEqual(answer, "The call was denied.")
        XCTAssertEqual(calls, 1)
        calls = 0
        do {
            _ = try await PhoneAgent.run(question: "Read", skills: [], tools: tools, model: { _ in
                #"{"tool":"read","arguments":{}}"#
            }, execute: { _ in calls += 1; return "result" })
            XCTFail("Must stop")
        } catch PhoneAgentError.exhausted {} catch { XCTFail("Unexpected error: \(error)") }
        XCTAssertEqual(calls, 8)
    }

    func testFailuresAndBadRequestsGoBackToTheModelInsteadOfEndingTheChat() async throws {
        struct Down: LocalizedError { var errorDescription: String? { "HTTP 500" } }
        let tools = [PhoneAgentTool(id: "read", description: "Read", schema: .object([:]))]
        var replies = [#"{"tool":"gone","arguments":{}}"#, #"{"tool":"read","arguments":{}}"#, "Couldn't check that."]
        var prompts: [String] = []
        let answer = try await PhoneAgent.run(question: "Read", skills: [], tools: tools, model: { prompts.append($0); return replies.removeFirst() },
                                              execute: { _ in throw Down() })
        XCTAssertEqual(answer, "Couldn't check that.")
        XCTAssertTrue(prompts[1].contains("Nothing ran."))
        XCTAssertTrue(prompts[2].contains("HTTP 500"))
    }

    func testTheLastRoundAsksForAnAnswerFromWhatWasFound() async throws {
        let tools = [PhoneAgentTool(id: "read", description: "Read", schema: .object([:]))]
        let answer = try await PhoneAgent.run(question: "Read", skills: [], tools: tools, promptLimit: 8000, model: { prompt in
            XCTAssertLessThanOrEqual(prompt.utf8.count, 8000)
            return prompt.contains("No more tools can run") ? "Here it is." : #"{"tool":"read","arguments":{}}"#
        }, execute: { _ in String(repeating: "x", count: 20_000) })
        XCTAssertEqual(answer, "Here it is.")
    }

    func testCancellationAfterModelPreventsExecution() async throws {
        let task = Task {
            try await PhoneAgent.run(question: "Read", skills: [], tools: [.init(id: "read", description: "Read", schema: .object([:]))], model: { _ in
                withUnsafeCurrentTask { $0?.cancel() }
                return #"{"tool":"read","arguments":{}}"#
            }, execute: { _ in XCTFail("Cancelled turn cannot act"); return "" })
        }
        do { _ = try await task.value; XCTFail("Must cancel") } catch is CancellationError {} catch { XCTFail("Unexpected error") }
    }

    func testLargeServerKeepsMatchingToolsWithinBudget() throws {
        let schema: PhoneToolJSON = .object(["type": .string("object")])
        var tools = (0..<90).map { PhoneAgentTool(id: "mcp_\($0)", description: "Nexus: filler_\($0). Unrelated work.", schema: schema) }
        tools.insert(.init(id: "mcp_search", description: "Nexus: memory_search. Search saved memories.", schema: schema), at: 70)
        let kept = try PhoneAgent.selectTools(tools, question: "Search my Nexus memory for Intercept", catalogLimit: 4000)
        XCTAssertTrue(kept.contains { $0.id == "mcp_search" }, "The matching tool must survive past the 64-tool cut")
        XCTAssertLessThanOrEqual(try kept.map(PhoneAgent.catalogEntry).joined(separator: "\n").utf8.count, 4000)
        XCTAssertLessThanOrEqual(try PhoneAgent.selectTools(tools, question: "anything", catalogLimit: 1_000_000).count, 64)
        XCTAssertTrue(try PhoneAgent.selectTools(tools, question: "yes, that one", catalogLimit: 4000, always: ["mcp_89"]).contains { $0.id == "mcp_89" })
    }

    func testLongResultIsShortenedForSmallContext() async throws {
        let tools = [PhoneAgentTool(id: "read", description: "Read", schema: .object([:]))]
        var prompts = 0
        let answer = try await PhoneAgent.run(question: "Read", skills: [], tools: tools, promptLimit: 8000, model: { prompt in
            prompts += 1
            XCTAssertLessThanOrEqual(prompt.utf8.count, 8000)
            if prompts == 1 { return #"{"tool":"read","arguments":{}}"# }
            XCTAssertTrue(prompt.contains("[Result shortened to fit this phone's context.]"))
            return "Done."
        }, execute: { _ in String(repeating: "é", count: 20_000) })
        XCTAssertEqual(answer, "Done.")
    }
    func testNexusRecencyToolsKeptAndGuidanceAdded() async throws {
        let schema: PhoneToolJSON = .object([:])
        var tools = (0..<90).map { PhoneAgentTool(id: "mcp_\($0)", description: "Nexus: filler_\($0). What I need to do and open tasks.", schema: schema) }
        tools.insert(.init(id: "mcp_brief", description: "Nexus: daily_brief. Morning summary.", schema: schema), at: 80)
        tools.insert(.init(id: "mcp_list", description: "Nexus: memory_list. List memories.", schema: schema), at: 85)
        let kept = try PhoneAgent.selectTools(tools, question: "What are the latest updates on what I need to do", catalogLimit: 2000)
        XCTAssertTrue(kept.contains { $0.id == "mcp_brief" })
        XCTAssertTrue(kept.contains { $0.id == "mcp_list" })
        var seen = ""
        _ = try await PhoneAgent.run(question: "what's new", skills: [], tools: kept, model: { prompt in seen = prompt; return "ok" }, execute: { _ in "" })
        XCTAssertTrue(seen.contains("Nexus notes:"))
        XCTAssertTrue(seen.contains("action_items holds only tasks"))
    }
    func testNoNexusGuidanceWithoutNexusTools() async throws {
        var seen = ""
        _ = try await PhoneAgent.run(question: "hi", skills: [], tools: [.init(id: "read", description: "Other: read. Read.", schema: .object([:]))], model: { prompt in seen = prompt; return "ok" }, execute: { _ in "" })
        XCTAssertFalse(seen.contains("Nexus notes:"))
    }
}
