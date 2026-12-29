// One question and its answer, as a reducer: events in, effects out.
// The app runs the effects; nothing here touches a radio, a socket or a clock.
import Foundation

public struct PocketChibiTurn {
    /// The current turn. Asides are separate: they are heard while an answer goes on.
    public enum Phase: Equatable, Sendable { case idle, hearing, thinking, speaking }

    public enum Event: Equatable {
        case device(PocketChibiDeviceMessage)
        case audio(PocketChibiAudioPacket)
        case drainElapsed(turn: UInt16)
        /// No new words for a while, though the device still hears something. `words` is false if there were none at all.
        case quiet(turn: UInt16, words: Bool)
        /// The words so far, while the person is still talking.
        case words(turn: UInt16, text: String, invited: Bool)
        /// `invited` means the person just said "Hey Chibi" alone, so the name is not needed again.
        case transcript(turn: UInt16, text: String, invited: Bool = false)
        /// A finished piece of the answer, ready for the screen and the speaker.
        case say(turn: UInt16, text: String)
        case encoded(turn: UInt16, frames: [Data])
        /// The answer is over: no more text and no more frames.
        case answered(turn: UInt16)
        case failed(turn: UInt16, message: String)
        /// Another device in the room answers this.
        case elsewhere(turn: UInt16)
        /// The link changed or went away.
        case linkLost
    }

    public enum Effect: Equatable {
        case startListening(turn: UInt16)
        case hear(turn: UInt16, [Data?])
        case waitForFrames(turn: UInt16)
        case endListening(turn: UInt16)
        case ask(turn: UInt16, text: String)
        /// Asked to be quiet: nothing is for Chibi now until its name is.
        case hush
        /// "Hey Chibi" with nothing after it: say that Chibi is listening.
        case greet(turn: UInt16)
        case speak(turn: UInt16, text: String)
        case send(PocketChibiPhoneMessage)
        /// Frames or credit arrived: send whatever `nextPacket` allows.
        case pump
        /// Stop all work for the turn.
        case stop(turn: UInt16)
    }

    /// Speech on its way to becoming text.
    private struct Hearing {
        /// Only a question if it calls Chibi by name.
        let aside: Bool
        var uplink = PocketChibiUplink()
        /// The total the device announced, while some of it is still missing.
        var expected: Int?
        var ended = false
        var words = ""
        /// They talked over the answer, so the name is not needed.
        var interrupted = false
        /// They did it with "stop".
        var stopped = false
        /// How many words came before the answer could be heard. nil if it was not heard meanwhile.
        var before: Int?
    }

    public private(set) var phase = Phase.idle
    public private(set) var turn: UInt16?
    private var hearings: [UInt16: Hearing] = [:]
    private var downlink = PocketChibiDownlink(turn: 0)
    /// The turn the device is speaking. It goes on for seconds after the last sound was sent.
    private var playing: UInt16?
    /// What Chibi says in `playing`.
    private var spoken = ""
    /// The device reported the first sound of `playing`.
    private var audible = false

    /// Any talk over an answer stops it. Otherwise only "Stop" or "Hey Chibi" does, so other people do not.
    public var anyTalkInterrupts = false

    public init() {}

    /// Speech in a live conversation, which may not be for Chibi.
    public func isAside(_ id: UInt16) -> Bool { hearings[id]?.aside == true }

    /// Whether anything still runs for this turn.
    public func isOpen(_ id: UInt16) -> Bool { hearings[id] != nil || (id == turn && phase != .idle) }

    public mutating func handle(_ event: Event) -> [Effect] {
        switch event {
        case let .device(message): return device(message)
        case let .audio(packet):
            guard var hearing = hearings[packet.turn], !hearing.ended else { return [] }
            let frames = hearing.uplink.add(packet)
            hearings[packet.turn] = hearing
            let effects: [Effect] = frames.isEmpty ? [] : [.hear(turn: packet.turn, frames)]
            guard let expected = hearing.expected, hearing.uplink.received >= expected else { return effects }
            return effects + endListening(packet.turn)
        case let .drainElapsed(id):
            guard let hearing = hearings[id], hearing.expected != nil, !hearing.ended else { return [] }
            return endListening(id)
        case let .quiet(id, words):
            // Sound without words in a live conversation may still lead up to "Hey Chibi".
            guard let hearing = hearings[id], !hearing.ended, words || !hearing.aside else { return [] }
            return endListening(id)
        case let .words(id, text, invited):
            guard let hearing = hearings[id], !hearing.ended, hearing.words != text else { return [] }
            hearings[id]?.words = text
            let stopped = hearing.aside ? interrupt(id, text) : []
            let called = !hearing.aside || hearings[id]?.interrupted == true || PocketChibiWake.read(text, invited: invited) != nil
            return stopped + [.send(.words(turn: id, text: text, called: called))]
        case let .transcript(id, text, invited):
            guard let hearing = hearings[id], hearing.ended else { return [] }
            var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
            // The final transcript sometimes comes back empty although the words were there before.
            if text.isEmpty, hearing.interrupted || (hearing.aside && PocketChibiWake.read(hearing.words, invited: false) != nil) { text = hearing.words }
            let stopped = hearing.aside ? interrupt(id, text) : []
            if hearings[id]?.stopped == true, PocketChibiWake.read(text, invited: false) == nil {
                // What came with it is other talk.
                text = "Stop"
            }
            return stopped + heard(id, text, aside: hearing.aside, invited: invited || hearings[id]?.interrupted == true)
        case let .say(id, text):
            guard id == turn, phase == .thinking || phase == .speaking else { return [] }
            spoken += text + " "
            // The device appends text as it comes, so the space between pieces is ours.
            return [.send(.text(turn: id, text: text + " ")), .speak(turn: id, text: text)]
        case let .encoded(id, frames):
            guard id == turn, phase == .thinking || phase == .speaking, !frames.isEmpty else { return [] }
            downlink.append(frames)
            guard phase == .thinking else { return [.pump] }
            phase = .speaking
            playing = id
            return [.send(.speak(turn: id)), .pump]
        case let .answered(id):
            guard id == turn else { return [] }
            switch phase {
            case .thinking: return end(id, sending: [.send(.done(turn: id))])
            case .speaking: downlink.finish(); return [.pump] + finishIfDrained()
            default: return []
            }
        case let .failed(id, message):
            guard isOpen(id) else { return [] }
            return end(id, sending: [.send(.error(turn: id, text: message))])
        case let .elsewhere(id):
            return hearings[id] == nil ? [] : end(id, sending: [.send(.done(turn: id))])
        case .linkLost: return endAll()
        }
    }

    /// The next audio packet the device has room for. Call `finishIfDrained` when it returns nil.
    public mutating func nextPacket(limit: Int) -> Data? {
        phase == .speaking ? downlink.next(limit: limit) : nil
    }
    /// Ends the turn once every frame of a finished answer has been sent.
    public mutating func finishIfDrained() -> [Effect] {
        guard phase == .speaking, downlink.isDrained, let id = turn else { return [] }
        return end(id, sending: [.send(.speakEnd(turn: id, frames: downlink.sent)), .send(.done(turn: id))])
    }

    private mutating func device(_ message: PocketChibiDeviceMessage) -> [Effect] {
        switch message {
        case let .pttDown(id, wake):
            // A repeated press message must not restart the turn it already opened.
            guard !isOpen(id) else { return [] }
            let old = wake ? [] : endAll()
            if !wake { turn = id; phase = .hearing }
            hearings[id] = Hearing(aside: wake)
            if playing != nil, audible { hearings[id]?.before = 0 }
            return old + [.startListening(turn: id)]
        case let .pttUp(id, frames):
            guard var hearing = hearings[id], hearing.expected == nil, !hearing.ended else { return [] }
            guard hearing.uplink.received < frames else { return endListening(id) }
            hearing.expected = frames
            hearings[id] = hearing
            return [.waitForFrames(turn: id)]
        case let .credit(id, upto):
            guard id == turn, phase == .speaking else { return [] }
            downlink.grant(upto: upto)
            return [.pump]
        case let .cancel(id):
            if id == playing { playing = nil; audible = false }
            let older = hearings[id]?.aside == true ? endAsides(before: id) : []
            return isOpen(id) ? older + end(id, sending: []) : older
        case let .metric(id, _):
            // The first sound. Words from before it were not said over the answer.
            guard id == playing else { return [] }
            audible = true
            for (key, hearing) in hearings { hearings[key]?.before = PocketChibiInterruption.count(hearing.words) }
            return []
        case let .played(id):
            if id == playing { playing = nil }
            return []
        case .hello, .status, .settings, .beat, .wifiFound, .wifiSaved, .update, .timerStop, .photo, .photoCancel: return []
        }
    }

    private mutating func endListening(_ id: UInt16) -> [Effect] {
        hearings[id]?.ended = true
        return (hearings[id]?.aside == true ? [] : [.send(.thinking(turn: id))]) + [.endListening(turn: id)]
    }

    private mutating func heard(_ id: UInt16, _ text: String, aside: Bool, invited: Bool) -> [Effect] {
        // The device knows whether noise is worth mentioning.
        let nothing: [Effect] = [.send(.done(turn: id))]
        guard !text.isEmpty else { return end(id, sending: nothing) }
        guard aside else {
            begin(id)
            return [.send(.heard(turn: id, text: text)), .ask(turn: id, text: text)]
        }
        guard let call = PocketChibiWake.read(text, invited: invited) else { return end(id, sending: nothing) }
        let old = endAsides(before: id) + (turn.map { $0 != id && phase != .idle ? end($0, sending: []) : [] } ?? [])
        begin(id)
        switch call {
        case let .question(question): return old + [.send(.heard(turn: id, text: question)), .ask(turn: id, text: question)]
        case .called: return old + [.send(.heard(turn: id, text: text)), .greet(turn: id)]
        case .stop: return old + [.hush, .send(.heard(turn: id, text: text))] + end(id, sending: nothing)
        }
    }
    private mutating func begin(_ id: UInt16) {
        hearings[id] = nil
        turn = id; phase = .thinking
        downlink = PocketChibiDownlink(turn: id)
        playing = nil; audible = false; spoken = ""
    }

    /// Silences the answer as soon as a person talks over it, long before they finish.
    private mutating func interrupt(_ id: UInt16, _ text: String) -> [Effect] {
        guard let hearing = hearings[id], !hearing.interrupted else { return [] }
        let named = PocketChibiWake.read(text, invited: false) != nil
        let stop = hearing.before.map { PocketChibiInterruption.stops(text, over: spoken, skipping: $0) } ?? false
        let over = anyTalkInterrupts && hearing.before.map { PocketChibiInterruption.interrupts(text, over: spoken, skipping: $0) } ?? false
        guard named && playing != nil || stop || over else { return [] }
        hearings[id]?.interrupted = true
        hearings[id]?.stopped = stop && !named
        guard let answer = playing else { return [] }
        playing = nil; audible = false
        // An end at no frames stops the speaker and leaves the microphone on.
        let quiet: [Effect] = [.send(.speakEnd(turn: answer, frames: 0))]
        return answer == turn && phase == .speaking ? end(answer, sending: quiet) : quiet
    }

    private mutating func end(_ id: UInt16, sending: [Effect]) -> [Effect] {
        hearings[id] = nil
        if id == turn { phase = .idle }
        return sending + [.stop(turn: id)]
    }
    /// Turn numbers wrap, so "before" is the shorter way round.
    private mutating func endAsides(before id: UInt16) -> [Effect] {
        hearings.filter { $1.aside && Int16(bitPattern: $0 &- id) < 0 }.keys.sorted().flatMap { end($0, sending: []) }
    }
    private mutating func endAll() -> [Effect] {
        playing = nil; audible = false; spoken = ""
        let current = turn.map { phase == .idle ? [] : end($0, sending: []) } ?? []
        return current + hearings.keys.sorted().flatMap { end($0, sending: []) }
    }
}
