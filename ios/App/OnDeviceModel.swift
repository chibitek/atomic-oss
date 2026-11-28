// FoundationModels behind CompanionCore's `OnDeviceLanguageModel`. The app
// runs on iOS 17, so every call is guarded; below iOS 26, or on a phone
// without Apple Intelligence, this reports why and is never asked to answer.
import Foundation
import CompanionCore
#if canImport(FoundationModels)
import FoundationModels
#endif

struct SystemOnDeviceModel: OnDeviceLanguageModel {
    func availability() async -> OnDeviceAvailability {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            let model = SystemLanguageModel.default
            switch model.availability {
            case .available:
                if #available(iOS 26.4, *) { return .available(contextSize: model.contextSize) }
                return .available(contextSize: 4096)
            case .unavailable(.appleIntelligenceNotEnabled):
                return .unavailable(.notEnabled)
            case .unavailable(.deviceNotEligible):
                return .unavailable(.deviceNotEligible)
            case .unavailable(.modelNotReady):
                return .unavailable(.modelNotReady)
            case .unavailable:
                return .unavailable(.unsupported)
            }
        }
        return .unavailable(.osTooOld)
        #else
        return .unavailable(.unsupported)
        #endif
    }

    func respond(instructions: String, prompt: String, maxTokens: Int) async throws -> String {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            guard case .available = SystemLanguageModel.default.availability else {
                if case let .unavailable(reason) = await availability() { throw OnDeviceError.unavailable(reason) }
                throw OnDeviceError.unavailable(.unsupported)
            }
            var options = GenerationOptions()
            if maxTokens > 0 { options.maximumResponseTokens = maxTokens }
            let session = instructions.isEmpty ? LanguageModelSession() : LanguageModelSession(instructions: instructions)
            do {
                return try await session.respond(to: prompt, options: options).content
            } catch let error as LanguageModelSession.GenerationError {
                throw OnDeviceError.generation(Self.code(error))
            } catch let error as OnDeviceError {
                throw error
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw OnDeviceError.generation(String(describing: error))
            }
        }
        #endif
        throw OnDeviceError.unavailable(.osTooOld)
    }

    #if canImport(FoundationModels)
    @available(iOS 26.0, *)
    private static func code(_ error: LanguageModelSession.GenerationError) -> String {
        switch error {
        case .exceededContextWindowSize: "context-window-exceeded"
        case .guardrailViolation: "guardrail-violation"
        case .unsupportedLanguageOrLocale: "unsupported-language"
        case .assetsUnavailable: "assets-unavailable"
        case .rateLimited: "rate-limited"
        case .concurrentRequests: "concurrent-requests"
        case .refusal: "refusal"
        default: "generation-failed"
        }
    }
    #endif
}

#if DEBUG
/// A canned stand-in for `SystemOnDeviceModel`, gated behind
/// `-local-chat-preview`. Never touches FoundationModels or the simulator's
/// actual Apple Intelligence state, so UI tests get a deterministic reply
/// instead of depending on what the host machine happens to support.
///
/// A class, not a struct: a "hold" request parks itself on `held` until
/// something outside this instance calls `releaseHeld()`. `Task.sleep` would
/// not do, because it is cancellation-cooperative — the instant Stop cancels
/// its `Task`, the sleep throws and the request exits, so it can never stand
/// in for "the old request is genuinely still pending" once a second send
/// has already started.
final class FixtureOnDeviceModel: OnDeviceLanguageModel, @unchecked Sendable {
    var available: Bool
    private let lock = NSLock()
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init(available: Bool) {
        self.available = available
    }

    func availability() async -> OnDeviceAvailability {
        available ? .available(contextSize: 4096) : .unavailable(.notEnabled)
    }

    /// Resumes every request currently parked by a "hold" prompt. A no-op
    /// when nothing is held.
    func releaseHeld() {
        lock.lock()
        let toResume = waiters
        waiters = []
        lock.unlock()
        for waiter in toResume { waiter.resume() }
    }

    func respond(instructions: String, prompt: String, maxTokens: Int) async throws -> String {
        // Only the *current* turn matches: transcript context can carry an
        // earlier "hold"/"trigger error" message as history, and that must
        // not re-arm this for an unrelated later request.
        if prompt.hasSuffix("hold\n\nAssistant:") {
            await withCheckedContinuation { continuation in
                lock.lock()
                waiters.append(continuation)
                lock.unlock()
            }
            return "fixture: should have been cancelled"
        }
        if prompt.hasSuffix("trigger error\n\nAssistant:") {
            // A real, non-cancellation failure: lets a test exercise
            // Session.sendLocalChat's generation-failure `catch` branch
            // deterministically, without depending on availability being
            // unavailable (which would also disable the composer).
            throw OnDeviceError.generation("fixture-error")
        }
        // A deliberate, deterministic delay: an instant reply can resolve
        // (and flip localChatGenerating back off) before XCUITest's first
        // existence poll ever samples it — observed polling lands upward of
        // a second out, so a sub-second delay is not a reliable margin.
        try await Task.sleep(for: .seconds(2))
        if prompt.hasSuffix("show code\n\nAssistant:") {
            return "Here is the result.\n\n```swift\nprint(\"Private implementation\")\n```"
        }
        return "Fixture reply."
    }
}
#endif
