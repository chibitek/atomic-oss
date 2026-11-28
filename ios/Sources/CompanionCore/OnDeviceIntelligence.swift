// Apple's on-device model on the phone, kept apart from the model itself.
//
// The FoundationModels calls live in the app behind `OnDeviceLanguageModel`,
// so the budget, the prompts and the timeout here build and test with
// `swift test` on any Mac. The budget mirrors the Mac engine
// (server/drivers/apple-intelligence.ts): 6000 tokens at 4 characters a
// token, the new text always in, earlier messages newest first, the oldest
// dropped.
import Foundation

public enum OnDeviceUnavailableReason: String, Sendable, Equatable {
    case notEnabled = "not-enabled"
    case deviceNotEligible = "device-not-eligible"
    case modelNotReady = "model-not-ready"
    case osTooOld = "os-too-old"
    case unsupported = "unsupported"
    case turnedOff = "turned-off"

    public var message: String {
        switch self {
        case .notEnabled:
            "Turn on Apple Intelligence in Settings > Apple Intelligence & Siri."
        case .deviceNotEligible:
            "This iPhone can't run Apple Intelligence. It needs iPhone 15 Pro or newer."
        case .modelNotReady:
            "Apple Intelligence is still downloading its model. Try again in a few minutes."
        case .osTooOld:
            "Apple Intelligence on this iPhone needs iOS 26 or later."
        case .unsupported:
            "Apple Intelligence isn't available on this device."
        case .turnedOff:
            "Turned off in Atomic's settings."
        }
    }
}

public enum OnDeviceAvailability: Sendable, Equatable {
    case available(contextSize: Int)
    case unavailable(OnDeviceUnavailableReason)

    public var isAvailable: Bool {
        if case .available = self { return true }
        return false
    }
}

public enum OnDeviceError: Error, Equatable, LocalizedError {
    case unavailable(OnDeviceUnavailableReason)
    case timedOut
    case emptyInput
    case generation(String)

    public var errorDescription: String? {
        switch self {
        case let .unavailable(reason): reason.message
        case .timedOut: "Apple Intelligence took too long to answer."
        case .emptyInput: "There's nothing to work on yet."
        case let .generation(code): Self.generationMessage(code)
        }
    }

    public static func generationMessage(_ code: String) -> String {
        switch code {
        case "context-window-exceeded": "That's too long for Apple Intelligence on this iPhone."
        case "guardrail-violation", "refusal": "Apple Intelligence declined this request."
        case "unsupported-language": "Apple Intelligence doesn't support this language yet."
        case "assets-unavailable": "Apple Intelligence is still downloading its model. Try again in a few minutes."
        case "rate-limited", "concurrent-requests": "Apple Intelligence is busy. Try again in a moment."
        default: "Apple Intelligence couldn't finish this."
        }
    }
}

/// The model the phone talks to: FoundationModels in the app, a fake in tests.
public protocol OnDeviceLanguageModel: Sendable {
    func availability() async -> OnDeviceAvailability
    func respond(instructions: String, prompt: String, maxTokens: Int) async throws -> String
}

public struct OnDeviceTurn: Sendable, Equatable {
    public enum Role: Sendable, Equatable { case user, assistant }
    public var role: Role
    public var text: String

    public init(role: Role, text: String) {
        self.role = role
        self.text = text
    }
}

public struct OnDeviceRequest: Sendable, Equatable {
    public var instructions: String
    public var prompt: String
    public var maxTokens: Int
    /// Transcript turns left out, oldest first.
    public var dropped: Int
}

public enum OnDeviceBudget {
    public static let inputTokens = 6000
    public static let replyTokens = 1500
    static let charsPerToken = 4

    public static func estimateTokens(_ text: String) -> Int {
        (text.count + charsPerToken - 1) / charsPerToken
    }

    static func clip(_ text: String, tokens: Int) -> String {
        let chars = max(0, tokens * charsPerToken)
        guard text.count > chars else { return text }
        return String(text.prefix(max(0, chars - 1))) + "…"
    }

    /// 6000 tokens, less when the context cannot also hold a full reply.
    public static func inputBudget(contextSize: Int) -> Int {
        guard contextSize > 0 else { return inputTokens }
        return max(1000, min(inputTokens, contextSize - replyTokens - 200))
    }

    public static func shape(
        instructions: String,
        transcript: [OnDeviceTurn],
        text: String,
        budget: Int = inputTokens
    ) -> OnDeviceRequest {
        let instructions = clip(instructions.trimmingCharacters(in: .whitespacesAndNewlines), tokens: budget / 2)
        var remaining = budget - estimateTokens(instructions)
        let latest = clip(text, tokens: max(0, remaining - 50))
        remaining -= estimateTokens(latest) + 50
        var kept: [String] = []
        var index = transcript.count - 1
        while index >= 0 {
            let turn = transcript[index]
            let line = "\(turn.role == .user ? "User" : "Assistant"): \(turn.text)"
            let cost = estimateTokens(line) + 1
            if cost > remaining { break }
            kept.insert(line, at: 0)
            remaining -= cost
            index -= 1
        }
        let prompt = kept.isEmpty
            ? latest
            : "Here is our conversation so far:\n\n\(kept.joined(separator: "\n\n"))\n\n\(latest)"
        return OnDeviceRequest(instructions: instructions, prompt: prompt, maxTokens: replyTokens, dropped: index + 1)
    }
}

/// What the composer's on-device actions do. Each returns text for the
/// composer; nothing here sends.
public enum OnDeviceAction: Sendable, Equatable {
    case rewrite(draft: String)
    case summarize
    case translate(text: String, language: String)
    case draftReply
    case answer(question: String)
    case standaloneAnswer(question: String)

    var instructions: String {
        switch self {
        case .rewrite:
            "Rewrite the user's draft message so it is clear, friendly and concise. Keep its meaning and language. Reply with only the rewritten message."
        case .summarize:
            "Summarize the conversation in a few short bullet points. Reply with only the summary."
        case let .translate(_, language):
            "Translate the text into \(language). Reply with only the translation."
        case .draftReply:
            "Draft the user's next message in this conversation, replying to the latest message from the other side. Write it in the user's voice. Reply with only the message."
        case .answer:
            "You are a helpful assistant running on the user's iPhone while their computer is unreachable. You have no tools, files or internet access. Answer briefly and say so if the question needs the computer."
        case .standaloneAnswer:
            "You are a helpful assistant running locally on the user's iPhone. You have no tools, files, internet access, or connection to a computer. Answer briefly and say so if the question can't be answered without one."
        }
    }

    var text: String {
        switch self {
        case let .rewrite(draft): "Draft:\n\(draft)"
        case .summarize: "Summarize the conversation above."
        case let .translate(text, _): "Text:\n\(text)"
        case .draftReply: "Write my reply."
        case let .answer(question): "User: \(question)\n\nAssistant:"
        case let .standaloneAnswer(question): "User: \(question)\n\nAssistant:"
        }
    }

    var usesTranscript: Bool {
        switch self {
        case .summarize, .draftReply, .answer, .standaloneAnswer: true
        case .rewrite, .translate: false
        }
    }

    var needsTranscript: Bool {
        switch self {
        case .summarize, .draftReply: true
        default: false
        }
    }

    public func request(transcript: [OnDeviceTurn], contextSize: Int) -> OnDeviceRequest {
        OnDeviceBudget.shape(
            instructions: instructions,
            transcript: usesTranscript ? transcript : [],
            text: text,
            budget: OnDeviceBudget.inputBudget(contextSize: contextSize)
        )
    }
}

public struct OnDeviceIntelligence: Sendable {
    public let model: any OnDeviceLanguageModel
    public var timeout: Duration

    public init(model: any OnDeviceLanguageModel, timeout: Duration = .seconds(45)) {
        self.model = model
        self.timeout = timeout
    }

    public func availability() async -> OnDeviceAvailability {
        await model.availability()
    }

    public func respond(instructions: String, prompt: String, maxTokens: Int = OnDeviceBudget.replyTokens) async throws -> String {
        let model = self.model
        let timeout = self.timeout
        return try await withThrowingTaskGroup(of: String?.self) { group in
            group.addTask { try await model.respond(instructions: instructions, prompt: prompt, maxTokens: maxTokens) }
            group.addTask {
                try await Task.sleep(for: timeout)
                return nil
            }
            defer { group.cancelAll() }
            guard let first = try await group.next(), let text = first else { throw OnDeviceError.timedOut }
            return text
        }
    }

    public func run(_ action: OnDeviceAction, transcript: [OnDeviceTurn] = []) async throws -> String {
        let contextSize: Int
        switch await availability() {
        case let .available(size): contextSize = size
        case let .unavailable(reason): throw OnDeviceError.unavailable(reason)
        }
        if case let .rewrite(draft) = action, draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw OnDeviceError.emptyInput
        }
        if case let .translate(text, _) = action, text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw OnDeviceError.emptyInput
        }
        if action.needsTranscript, transcript.isEmpty { throw OnDeviceError.emptyInput }
        let request = action.request(transcript: transcript, contextSize: contextSize)
        let text = try await respond(instructions: request.instructions, prompt: request.prompt, maxTokens: request.maxTokens)
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

}
