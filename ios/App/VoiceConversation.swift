// Voice mode: a hands-free conversation with one bot, owned by the session
// so it survives leaving the chat. Turn it on in the composer's voice
// button and it stays on across bots until the X closes it.
//
// One loop, no push-to-talk and no review screen: listen until a pause,
// send the words, speak the settled reply, listen again. Listening runs on
// the warm `WalkieMic` and Apple's recognizer; replies are spoken by
// ElevenLabs straight from the phone, falling back to the phone's own
// voice, exactly like Walkie did. Tapping the voice button while the bot
// talks interrupts it and goes back to listening.
import AVFoundation
import CompanionCore
import Speech
import SwiftUI

@MainActor
@Observable
final class VoiceConversation {
    enum Phase: Equatable { case idle, listening, sending, waiting, speaking }

    /// Voice mode is on. Stays on across chats until `stop`.
    private(set) var active = false
    private(set) var phase: Phase = .idle
    /// The live transcript while listening, shown in the voice pill.
    private(set) var heard = ""
    /// One short line when something needs attention.
    private(set) var note: String?
    /// Who is being talked to, for the pill label.
    private(set) var botName = ""

    /// End a turn after this long without new words.
    private static let silence: TimeInterval = 1.4
    /// Give up waiting on any single utterance after this long.
    private static let maxListen: TimeInterval = 90
    /// Stop waiting for an answer after this long; the chat still gets it.
    private static let patience: TimeInterval = 10 * 60

    /// Back-reference only; the session owns this engine.
    private weak var session: Session?
    private let mic = WalkieMic()
    private let player = WalkiePlayer()
    private let synthesizer = AVSpeechSynthesizer()
    private let voiceDelegate = VoiceConversationDelegate()

    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var ready = false
    private var preparing = false

    private var bot: Bot?
    private var threadId = ""
    private var baseline: Set<String> = []
    private var sentAt = Date()
    private var patienceNoted = false
    private var lastPartialAt = Date()
    private var listenStartedAt = Date()
    private var silenceWatch: Task<Void, Never>?
    private var finalArrived = false
    private var finalWaiter: CheckedContinuation<Void, Never>?

    private var replyVoice: String?
    private var speaking: Task<Void, Never>?
    private var deviceWaiter: CheckedContinuation<Void, Never>?

    /// Barge-in: while the bot talks, the echo-cancelled mic keeps
    /// listening. Real words (not speaker echo) stop the voice and hand
    /// the floor back. Needs a real room to tune; see below.
    private var bargeRequest: SFSpeechAudioBufferRecognitionRequest?
    private var bargeRecognition: SFSpeechRecognitionTask?
    private var speakStartedAt = Date()
    /// Ignore the first moment of playback (transients, ducking fades).
    private static let bargeGrace: TimeInterval = 1.0
    /// Short blips are usually echo residue; wait for real words.
    private static let bargeMinChars = 3

    init() {
        synthesizer.delegate = voiceDelegate
        voiceDelegate.onFinish = { [weak self] in
            self?.deviceWaiter?.resume()
            self?.deviceWaiter = nil
        }
    }

    // MARK: - On, off, rebind

    /// Toggle from the composer's voice button. Turning on binds this bot
    /// and starts listening; turning off stops everything.
    func toggle(session: Session, bot: Bot) {
        if active {
            stop()
        } else {
            start(session: session, bot: bot)
        }
    }

    func start(session: Session, bot: Bot) {
        self.session = session
        bind(bot: bot)
        guard !active else { return }
        active = true
        note = nil
        Haptics.impact(.medium)
        Task { await prepareAndListen() }
    }

    /// Point voice mode at another bot, keeping it on. A pending answer for
    /// the old thread is dropped; the new turn starts fresh.
    func bind(bot: Bot) {
        let moved = bot.threadId != threadId
        self.bot = bot
        threadId = bot.threadId
        botName = bot.name
        if moved, phase == .waiting {
            baseline = []
            patienceNoted = false
            if active { listen() }
        }
    }

    func stop() {
        active = false
        shutdownLoop()
        note = nil
        phase = .idle
    }

    private func shutdownLoop() {
        silenceWatch?.cancel()
        silenceWatch = nil
        cancelBargeIn()
        cancelRecognition()
        mic.cool()
        ready = false
        stopVoice()
    }

    /// Back from quiet: pick the loop back up where suspend left it.
    func resume() {
        guard active, phase == .idle else { return }
        Task { await prepareAndListen() }
    }

    /// App going quiet: park the mic and the voice, keep the on switch.
    func suspend() {
        silenceWatch?.cancel()
        silenceWatch = nil
        cancelBargeIn()
        cancelRecognition()
        mic.cool()
        ready = false
        stopVoice()
        if phase == .listening || phase == .speaking { phase = .idle }
    }

    // MARK: - Listening

    private func prepareAndListen() async {
        guard active else { return }
        if ready {
            listen()
            return
        }
        guard !preparing else { return }
        preparing = true
        defer { preparing = false }
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard active, speech == .authorized, await AVAudioApplication.requestRecordPermission() else {
            if active { note = String(localized: "Voice mode needs Microphone and Speech Recognition access. Turn them on in Settings.") }
            return
        }
        recognizer = Dictation.localeCandidates()
            .compactMap { SFSpeechRecognizer(locale: $0) }
            .first { $0.isAvailable }
        guard active, recognizer != nil else {
            if active { note = String(localized: "Speech recognition isn't available for this language.") }
            return
        }
        do {
            try await mic.warmForConversation()
        } catch {
            if active { note = String(localized: "Couldn't start the microphone.") }
            return
        }
        ready = true
        if active { listen() }
    }

    private func listen() {
        guard active, ready, phase != .listening else { return }
        cancelRecognition()
        guard let recognizer else { return }
        heard = ""
        phase = .listening
        lastPartialAt = Date()
        listenStartedAt = Date()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        self.request = request
        finalArrived = false
        mic.route(request)
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let done = result?.isFinal == true || error != nil
            Task { @MainActor in self?.recognized(text, done: done) }
        }
        silenceWatch?.cancel()
        silenceWatch = Task { [weak self] in
            while let self, !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                self.checkSilence()
            }
        }
    }

    private func recognized(_ text: String?, done: Bool) {
        guard active, phase == .listening else { return }
        if let text, !text.isEmpty {
            heard = text
            lastPartialAt = Date()
        }
        if done { resumeFinal() }
    }

    private func checkSilence() {
        guard active, phase == .listening else { return }
        let quiet = Date().timeIntervalSince(lastPartialAt)
        if !heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, quiet >= Self.silence {
            finishTurn()
        } else if Date().timeIntervalSince(listenStartedAt) >= Self.maxListen {
            finishTurn()
        }
    }

    private func finishTurn() {
        guard active, phase == .listening else { return }
        phase = .sending
        silenceWatch?.cancel()
        silenceWatch = nil
        mic.route(nil)
        request?.endAudio()
        Task { [weak self] in
            await self?.waitForFinal()
            self?.cancelRecognition()
            await self?.autoSend()
        }
    }

    private func waitForFinal() async {
        guard !finalArrived else { return }
        await withCheckedContinuation { continuation in
            finalWaiter = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1000))
                self?.resumeFinal()
            }
        }
    }

    private func resumeFinal() {
        finalArrived = true
        finalWaiter?.resume()
        finalWaiter = nil
    }

    private func cancelRecognition() {
        mic.route(nil)
        recognition?.cancel()
        recognition = nil
        request = nil
        resumeFinal()
    }

    // MARK: - Sending and answers

    private func autoSend() async {
        guard active, phase == .sending, let session, let bot else {
            if active { listen() }
            return
        }
        let words = heard.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else {
            listen()
            return
        }
        heard = words
        baseline = Set(session.state.transcript(forThread: threadId).map(\.id))
        patienceNoted = false
        sentAt = Date()
        // Walkie speaks through ElevenLabs on the phone. Only carry the
        // agent's saved voice across when the computer is using the same
        // provider; Fish, system, and Chatterbox IDs are not compatible.
        replyVoice = await session.configStatus()?.walkieAgentVoice(bot.voice)
        session.actionError = nil
        await session.send(words, to: .bot(bot))
        guard active, phase == .sending else { return }
        if let error = session.actionError {
            session.actionError = nil
            baseline = []
            note = error
            listen()
            return
        }
        phase = .waiting
    }

    /// The owning view calls this on every state change; speaks the answer
    /// once the turn settles, then listens again.
    func observed(state: CompanionState) {
        guard active, phase == .waiting, !threadId.isEmpty else { return }
        let busy = state.bot(forThread: threadId)?.currentTaskBusy == true
        if let answer = Walkie.settledReply(
            transcript: state.transcript(forThread: threadId),
            baseline: baseline,
            busy: busy
        ) {
            baseline = []
            Haptics.success()
            speak(answer, agentVoice: replyVoice)
        } else if !patienceNoted, Date().timeIntervalSince(sentAt) > Self.patience {
            patienceNoted = true
            note = String(localized: "\(botName) is still working. The answer will be in the chat.")
        }
    }

    // MARK: - Interrupting

    /// Talked over, or tapped, while the bot talks: stop the voice and go
    /// back to listening. If the bot's turn is still running, stop that
    /// too so a stale answer never plays over the new turn.
    func interrupt() async {
        guard active, let session else { return }
        if phase == .speaking {
            cancelBargeIn()
            stopVoice()
            baseline = []
            listen()
            return
        }
        guard let bot, bot.currentTaskBusy == true else { return }
        await session.interrupt(bot: bot)
        baseline = []
        note = String(localized: "Stopped \(bot.name).")
        if phase == .waiting { listen() }
    }

    /// Play a short sample with the current voice settings, for the
    /// voice sheet. Only when no conversation is running.
    func sample() {
        guard phase == .idle else { return }
        Task { [weak self] in
            await self?.play(["Hi. This is how your agents will sound in voice mode."], agentVoice: nil)
        }
    }

    // MARK: - Voice out

    private func speak(_ text: String, agentVoice: String?) {
        stopVoice()
        let parts = Walkie.utterances(Walkie.speakable(text))
        guard !parts.isEmpty, active else {
            if active { listen() }
            return
        }
        phase = .speaking
        startBargeIn()
        speaking = Task { [weak self] in
            await self?.play(parts, agentVoice: agentVoice)
            guard let self, !Task.isCancelled else { return }
            self.speaking = nil
            self.cancelBargeIn()
            if self.active, self.phase == .speaking { self.listen() }
        }
    }

    private func startBargeIn() {
        guard active, let recognizer else { return }
        cancelBargeIn()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        bargeRequest = request
        speakStartedAt = Date()
        mic.route(request)
        bargeRecognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString ?? ""
            let done = result?.isFinal == true || error != nil
            Task { @MainActor in self?.bargeHeard(text, done: done) }
        }
    }

    private func bargeHeard(_ text: String, done: Bool) {
        if done { return }
        guard active, phase == .speaking else { return }
        guard Date().timeIntervalSince(speakStartedAt) > Self.bargeGrace else { return }
        guard text.trimmingCharacters(in: .whitespacesAndNewlines).count >= Self.bargeMinChars else { return }
        bargeIn()
    }

    private func bargeIn() {
        guard active, phase == .speaking else { return }
        cancelBargeIn()
        stopVoice()
        baseline = []
        Haptics.impact(.medium)
        Task { [weak self] in
            if let self, let session = self.session, let bot = self.bot, bot.currentTaskBusy == true {
                await session.interrupt(bot: bot)
            }
            self?.listen()
        }
    }

    /// Only call when no listen turn owns the mic tap: end of a reply,
    /// an interruption, shutdown, or suspend.
    private func cancelBargeIn() {
        mic.route(nil)
        bargeRecognition?.cancel()
        bargeRecognition = nil
        bargeRequest = nil
    }

    /// ElevenLabs from this phone, one utterance at a time, fetching the next
    /// while the current one plays. Without a key, or on any failure, the
    /// phone's own voice reads instead.
    private func play(_ parts: [String], agentVoice: String?) async {
        guard let key = WalkieVoiceKey.read() else {
            note = String(localized: "Add your ElevenLabs key in Settings for bot voices. Using the phone's voice for now.")
            return await deviceSpeak(parts.joined(separator: " "))
        }
        let defaults = UserDefaults.standard
        let useAgentVoices = defaults.object(forKey: WalkieVoicePrefs.useAgentVoices) as? Bool ?? true
        let chosen = defaults.string(forKey: WalkieVoicePrefs.voiceId)
        var candidates: [String] = []
        for voice in [useAgentVoices ? agentVoice : nil, chosen, ElevenLabs.defaultVoiceId] {
            if let voice, !voice.isEmpty, !candidates.contains(voice) { candidates.append(voice) }
        }

        var voice = ElevenLabs.defaultVoiceId
        var audio: Data?
        var failure: Error?
        for candidate in candidates {
            do {
                audio = try await ElevenLabs.speech(text: parts[0], voiceId: candidate, key: key)
                voice = candidate
                break
            } catch {
                guard !Task.isCancelled else { return }
                failure = error
                if let status = (error as? ElevenLabs.Failure)?.status, [401, 402, 403, 429].contains(status) { break }
            }
        }
        guard var current = audio else {
            return await fallBack(parts, failure: failure)
        }

        for index in parts.indices {
            var next: Task<Data, Error>?
            if index + 1 < parts.count {
                let upcoming = parts[index + 1]
                let settled = voice
                next = Task { try await ElevenLabs.speech(text: upcoming, voiceId: settled, key: key) }
            }
            do {
                try await player.play(current)
            } catch {
                next?.cancel()
                guard !Task.isCancelled else { return }
                return await fallBack(Array(parts[index...]), failure: error)
            }
            guard !Task.isCancelled else { next?.cancel(); return }
            guard let next else { return }
            do {
                current = try await next.value
            } catch {
                guard !Task.isCancelled else { return }
                return await fallBack(Array(parts[(index + 1)...]), failure: error)
            }
        }
    }

    private func fallBack(_ parts: [String], failure: Error?) async {
        let reason = failure?.localizedDescription ?? String(localized: "ElevenLabs didn't answer.")
        note = String(localized: "\(reason) The phone read it instead.")
        await deviceSpeak(parts.joined(separator: " "))
    }

    private func deviceSpeak(_ text: String) async {
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = Self.bestDeviceVoice()
        await withCheckedContinuation { continuation in
            deviceWaiter = continuation
            synthesizer.speak(utterance)
        }
    }

    private static func bestDeviceVoice() -> AVSpeechSynthesisVoice? {
        let language = AVSpeechSynthesisVoice.currentLanguageCode()
        let voices = AVSpeechSynthesisVoice.speechVoices()
        let exact = voices.filter { $0.language == language }
        let pool = exact.isEmpty ? voices.filter { $0.language.hasPrefix(String(language.prefix(2))) } : exact
        return pool.max { $0.quality.rawValue < $1.quality.rawValue } ?? AVSpeechSynthesisVoice(language: language)
    }

    private func stopVoice() {
        speaking?.cancel()
        speaking = nil
        player.stop()
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        deviceWaiter?.resume()
        deviceWaiter = nil
        if phase == .speaking { phase = .idle }
    }
}

private final class VoiceConversationDelegate: NSObject, AVSpeechSynthesizerDelegate {
    var onFinish: (@MainActor () -> Void)?

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { finish() }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { finish() }

    private func finish() {
        let done = onFinish
        Task { @MainActor in done?() }
    }
}
