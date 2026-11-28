// One take at a time, decided in one place. Mabel PR #29: a doubled or
// repeated hotkey press started a second stream, or stopped a take 50 to
// 250 ms after it began, and the empty result was blamed on the model. Here
// every key event goes through this state machine on the main thread:
// presses inside the debounce window are ignored, a press while a take is
// still being finished is ignored, and a take shorter than the minimum is
// discarded quietly instead of reported as an error.
//
// A toggle take has no key held to end it: one left running hears the room
// (a TV, a call on the speakers) and the engine types words nobody said. It
// stops on its own after a stretch of silence, and at a hard length.
import Foundation

public enum TriggerMode: String, Codable, Sendable {
    /// Press once to start, again to stop (the key chord, Command+D by default).
    case toggle
    /// Record while the key is held (Right Option).
    case hold
}

public enum TakePhase: String, Codable, Sendable {
    case idle
    case recording
    /// Transcribing, cleaning up and inserting the take that just ended.
    case finishing
}

public enum TakeAction: Equatable, Sendable {
    case start
    case stop
    /// Esc: the take is dropped and nothing is inserted.
    case cancel
    /// Too short to be speech: dropped without an error.
    case discardTooShort
    case ignore
}

public struct TakeSession: Sendable {
    public private(set) var phase: TakePhase = .idle
    public private(set) var startedAt: TimeInterval?
    private var lastTransitionAt: TimeInterval = -.infinity
    private var lastVoiceAt: TimeInterval?
    public var minimumTakeSeconds: TimeInterval
    public var debounceSeconds: TimeInterval
    /// Toggle takes only: no voice for this long ends the take.
    public var silenceStopSeconds: TimeInterval
    /// Toggle takes only: the take ends at this length whatever it hears.
    public var maxTakeSeconds: TimeInterval

    public init(minimumTakeSeconds: TimeInterval = 0.3, debounceSeconds: TimeInterval = 0.25,
                silenceStopSeconds: TimeInterval = 20, maxTakeSeconds: TimeInterval = 600) {
        self.minimumTakeSeconds = minimumTakeSeconds
        self.debounceSeconds = debounceSeconds
        self.silenceStopSeconds = silenceStopSeconds
        self.maxTakeSeconds = maxTakeSeconds
    }

    /// Voice activity while recording: `.stop` when a toggle take has been
    /// quiet too long or has run too long.
    public mutating func audio(at time: TimeInterval, speaking: Bool, mode: TriggerMode) -> TakeAction {
        guard phase == .recording, let startedAt else { return .ignore }
        if speaking { lastVoiceAt = time }
        guard mode == .toggle else { return .ignore }
        let quietFor = time - (lastVoiceAt ?? startedAt)
        guard quietFor >= silenceStopSeconds || time - startedAt >= maxTakeSeconds else { return .ignore }
        return end(at: time)
    }

    public mutating func keyDown(at time: TimeInterval, mode: TriggerMode) -> TakeAction {
        guard time - lastTransitionAt >= debounceSeconds else { return .ignore }
        switch (phase, mode) {
        case (.idle, _):
            return begin(at: time)
        case (.recording, .toggle):
            return end(at: time)
        case (.recording, .hold), (.finishing, _):
            // key repeat while held, or a press while the last take finishes
            return .ignore
        }
    }

    public mutating func keyUp(at time: TimeInterval, mode: TriggerMode) -> TakeAction {
        guard mode == .hold, phase == .recording else { return .ignore }
        return end(at: time)
    }

    public mutating func escape(at time: TimeInterval) -> TakeAction {
        guard phase != .idle else { return .ignore }
        phase = .idle
        startedAt = nil
        lastTransitionAt = time
        return .cancel
    }

    /// The take's text is inserted (or failed): ready for the next one.
    public mutating func finished() {
        if phase == .finishing { phase = .idle }
    }

    /// The recorder could not start (no microphone, permission, engine).
    public mutating func failedToStart() {
        phase = .idle
        startedAt = nil
    }

    private mutating func begin(at time: TimeInterval) -> TakeAction {
        phase = .recording
        startedAt = time
        lastVoiceAt = nil
        lastTransitionAt = time
        return .start
    }

    private mutating func end(at time: TimeInterval) -> TakeAction {
        let duration = time - (startedAt ?? time)
        lastTransitionAt = time
        startedAt = nil
        if duration < minimumTakeSeconds {
            phase = .idle
            return .discardTooShort
        }
        phase = .finishing
        return .stop
    }
}
