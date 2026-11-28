// Chunked dictation (phase 1.1, approved by Erick Grau): text is committed a
// sentence or phrase at a time, at natural pauses, while the person keeps
// talking. Only cleaned, finalized chunks are typed into the app; the words
// still being recognized show in a small bubble near the caret and are never
// typed. Everything here is pure and driven by timestamps, so the rules are
// tested without audio (DictationCoreTests: "Chunked dictation").
//
//   ChunkSegmenter  when a chunk ends: end of a sentence, a pause of about
//                   1.2 s, or forced after about 18 s of continuous talk
//   BubbleModel     what the bubble shows: partial words, never committed text
//   ChunkLedger     what was typed, append-only, and undo of the last chunk
//   FocusGuard      pause when the focused app changes, resume when it returns
import Foundation

public struct ChunkTiming: Equatable, Sendable {
    /// Silence that ends a phrase.
    public var pauseSeconds: Double
    /// Talking this long without a boundary forces a chunk.
    public var maxChunkSeconds: Double

    public init(pauseSeconds: Double = 1.2, maxChunkSeconds: Double = 18) {
        self.pauseSeconds = min(max(pauseSeconds, 0.6), 3)
        self.maxChunkSeconds = min(max(maxChunkSeconds, 8), 30)
    }
}

public enum ChunkReason: String, Equatable, Sendable {
    case sentenceEnd
    case pause
    case forced
    case endOfTake
}

public enum SegmenterAction: Equatable, Sendable {
    /// Clean up and type this text: a finished sentence or phrase.
    case commit(String, ChunkReason)
    /// Ask the engine to finalize what it has heard so far (a forced chunk
    /// with nothing finalized yet). Its finalized text comes back as
    /// `finalized(_:at:)` and is committed as `.forced`.
    case requestFinalize
}

public struct ChunkSegmenter: Sendable {
    public let timing: ChunkTiming
    /// Finalized by the engine, not yet committed.
    public private(set) var pending = ""
    /// Still changing (the engine's volatile result).
    public private(set) var volatile = ""
    private var lastVoiceAt: Double?
    private var chunkStartedAt: Double?
    private var finalizeRequested = false
    private var forcing = false

    public init(timing: ChunkTiming = ChunkTiming()) {
        self.timing = timing
    }

    /// Voice activity for a stretch of audio ending at `time`.
    public mutating func voice(at time: Double, speaking: Bool) -> [SegmenterAction] {
        if speaking {
            lastVoiceAt = time
            if chunkStartedAt == nil { chunkStartedAt = time }
        }
        return tick(at: time)
    }

    public mutating func volatile(_ text: String) {
        volatile = text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Text the engine will not change again.
    public mutating func finalized(_ text: String, at time: Double) -> [SegmenterAction] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        volatile = ""
        guard !trimmed.isEmpty else { return tick(at: time) }
        pending = pending.isEmpty ? trimmed : "\(pending) \(trimmed)"
        if chunkStartedAt == nil { chunkStartedAt = time }
        if forcing {
            forcing = false
            finalizeRequested = false
            return [commitAll(.forced)]
        }
        var actions = commitSentences()
        actions += tick(at: time)
        return actions
    }

    /// Time passing: pauses and the forced-chunk limit.
    public mutating func tick(at time: Double) -> [SegmenterAction] {
        if !pending.isEmpty, let last = lastVoiceAt, time - last >= timing.pauseSeconds {
            return [commitAll(.pause)]
        }
        if let start = chunkStartedAt, time - start >= timing.maxChunkSeconds {
            if !pending.isEmpty { return [commitAll(.forced)] }
            if !finalizeRequested, !volatile.isEmpty {
                finalizeRequested = true
                forcing = true
                return [.requestFinalize]
            }
        }
        return []
    }

    /// The take ended: whatever is finalized is committed.
    public mutating func finish() -> [SegmenterAction] {
        volatile = ""
        return pending.isEmpty ? [] : [commitAll(.endOfTake)]
    }

    /// Up to the last sentence end, so a finished sentence is typed at once
    /// and a half sentence waits for its pause.
    private mutating func commitSentences() -> [SegmenterAction] {
        guard let end = pending.lastIndex(where: { ".!?".contains($0) }) else { return [] }
        let after = pending.index(after: end)
        // "3.5" or "e.g." mid-phrase is not a sentence end
        if after < pending.endIndex, !pending[after].isWhitespace { return [] }
        let sentence = String(pending[..<after]).trimmingCharacters(in: .whitespaces)
        pending = String(pending[after...]).trimmingCharacters(in: .whitespaces)
        resetChunk(keepClock: !pending.isEmpty)
        return sentence.isEmpty ? [] : [.commit(sentence, .sentenceEnd)]
    }

    private mutating func commitAll(_ reason: ChunkReason) -> SegmenterAction {
        let text = pending
        pending = ""
        resetChunk(keepClock: false)
        return .commit(text, reason)
    }

    private mutating func resetChunk(keepClock: Bool) {
        finalizeRequested = false
        if !keepClock { chunkStartedAt = nil }
    }
}

/// The floating bubble near the caret: the words being recognized right now.
/// Committed text is in the app already and never shown here.
public struct BubbleModel: Equatable, Sendable {
    public var text: String
    public var paused: Bool

    public static func make(pending: String, volatile: String, paused: Bool) -> BubbleModel {
        let parts = [pending, volatile].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return BubbleModel(text: parts.joined(separator: " "), paused: paused)
    }

    /// The last few words, so a long phrase stays readable in a small bubble.
    public func tail(maxCharacters: Int = 90) -> String {
        guard text.count > maxCharacters else { return text }
        let start = text.index(text.endIndex, offsetBy: -maxCharacters)
        let cut = text[start...].firstIndex(of: " ").map { text.index(after: $0) } ?? start
        return "…" + text[cut...]
    }
}

/// One typed chunk. `range` is where it went in the field, when the
/// Accessibility API reported it, so undo can check it is still there.
public struct InsertedChunk: Equatable, Sendable {
    public var text: String
    public var bundleId: String?
    public var location: Int?
    public var method: InsertionMethod

    public init(text: String, bundleId: String?, location: Int?, method: InsertionMethod) {
        self.text = text
        self.bundleId = bundleId
        self.location = location
        self.method = method
    }
}

public enum UndoPlan: Equatable, Sendable {
    /// Select exactly the chunk's characters and delete them (Accessibility).
    case removeRange(location: Int, length: Int)
    /// The chunk was pasted or cannot be located: the app's own Cmd+Z, which
    /// undoes exactly one paste.
    case appUndo
    case nothing
}

/// Append-only record of what was typed this session. Nothing in it is ever
/// edited: auto-correct of a later chunk only sees earlier chunks as context,
/// and undo removes whole chunks from the end, never rewrites one.
public struct ChunkLedger: Sendable {
    public private(set) var chunks: [InsertedChunk] = []

    public init() {}

    public mutating func append(_ chunk: InsertedChunk) {
        chunks.append(chunk)
    }

    /// The last one or two sentences, read-only context for cleaning up the next chunk.
    public func context(maxChunks: Int = 2) -> [String] {
        chunks.suffix(maxChunks).map(\.text)
    }

    /// How to undo the last chunk, given the field's current value (nil when
    /// it cannot be read). Removing by range only when the chunk's exact text
    /// is still at the same place; otherwise the app's own undo.
    public func undoPlan(currentValue: String?, focusedBundleId: String?) -> UndoPlan {
        guard let last = chunks.last else { return .nothing }
        guard last.bundleId == focusedBundleId else { return .nothing }
        if last.method == .accessibility, let location = last.location, let value = currentValue {
            let utf16 = Array(value.utf16)
            let length = last.text.utf16.count
            if location >= 0, location + length <= utf16.count,
               String(decoding: utf16[location..<(location + length)], as: UTF16.self) == last.text {
                return .removeRange(location: location, length: length)
            }
        }
        return .appUndo
    }

    public mutating func didUndoLast() {
        _ = chunks.popLast()
    }
}

public enum FocusEvent: Equatable, Sendable {
    case none
    /// Another app took focus: stop typing, keep what is heard for later.
    case pause(from: String?, to: String?)
    /// Back in the app the session started in.
    case resume
}

/// A dictation session belongs to the app it started in. Text is never typed
/// into another app because focus moved.
public struct FocusGuard: Sendable {
    public let sessionBundleId: String?
    public private(set) var paused = false

    public init(sessionBundleId: String?) {
        self.sessionBundleId = sessionBundleId
    }

    public mutating func focusChanged(to bundleId: String?) -> FocusEvent {
        if bundleId == sessionBundleId {
            guard paused else { return .none }
            paused = false
            return .resume
        }
        guard !paused else { return .none }
        paused = true
        return .pause(from: sessionBundleId, to: bundleId)
    }
}

/// Energy voice-activity detection: enough to find the 1 s pauses between
/// phrases. The level adapts to the room's noise floor.
public struct EnergyVAD: Sendable {
    private var noiseFloor: Float = 0.004
    public let ratio: Float

    public init(ratio: Float = 3) {
        self.ratio = ratio
    }

    public mutating func speaking(rms: Float) -> Bool {
        let speaking = rms > max(noiseFloor * ratio, 0.008)
        // follow the floor down quickly and up slowly, only while quiet
        if !speaking { noiseFloor = rms < noiseFloor ? rms * 0.5 + noiseFloor * 0.5 : noiseFloor * 0.98 + rms * 0.02 }
        return speaking
    }

    public static func rms(_ samples: UnsafeBufferPointer<Float>) -> Float {
        guard !samples.isEmpty else { return 0 }
        var sum: Float = 0
        for sample in samples { sum += sample * sample }
        return (sum / Float(samples.count)).squareRoot()
    }
}

/// Never re-type the context: a model that answers with the previous
/// sentences plus the new one has its echo cut, or is refused.
public enum ChunkContextGuard {
    public static func stripEcho(_ output: String, context: [String]) -> String {
        var text = output.trimmingCharacters(in: .whitespacesAndNewlines)
        for sentence in context.reversed() + context {
            let trimmed = sentence.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { continue }
            if text.lowercased().hasPrefix(trimmed.lowercased()) {
                text = String(text.dropFirst(trimmed.count)).trimmingCharacters(in: .whitespaces)
            }
        }
        return text
    }
}

/// Joining chunks into one piece of text.
public enum ChunkJoiner {
    /// Words that start a phrase in the middle of a sentence. Only these are
    /// lower-cased after a chunk that did not end a sentence, so a name that
    /// starts a chunk ("Sarah said") keeps its capital.
    static let continuationWords: Set<String> = [
        "and", "but", "so", "or", "then", "because", "which", "that", "when", "where", "while", "if", "though",
        "the", "a", "an", "to", "of", "in", "on", "at", "for", "with", "from", "by", "as", "about", "after", "before",
        "we", "you", "they", "he", "she", "it", "this", "these", "those", "there", "is", "are", "was", "were",
        "will", "would", "can", "could", "should", "also", "just", "not", "maybe", "plus", "until", "unless",
    ]

    /// A chunk that continues the previous one's sentence starts in lower case.
    public static func continuing(_ text: String, after previous: String?) -> String {
        guard let previous = previous?.trimmingCharacters(in: .whitespaces), let last = previous.last,
              !".!?:\n".contains(last), let first = text.split(separator: " ").first else { return text }
        let word = String(first)
        let bare = word.trimmingCharacters(in: .punctuationCharacters).lowercased()
        guard continuationWords.contains(bare), word.first?.isUppercase == true, word.dropFirst().allSatisfy({ !$0.isUppercase }) else { return text }
        return word.prefix(1).lowercased() + text.dropFirst()
    }

    /// "Scratch that" said on its own: remove the last chunk.
    public static func isScratchThat(_ raw: String) -> Bool {
        TranscriptIntegrity.words(raw) == ["scratch", "that"]
    }
}
