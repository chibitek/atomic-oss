// Walkie's microphone and speaker.
//
// The composer's dictation sets up the audio session and a fresh engine on
// every tap, and does it on the main thread — fine for a button you press
// once per message, choppy for a walkie-talkie. Here the session and engine
// are set up once, off the main thread, when Walkie opens, and stay running
// while it is on screen. A press only points the running tap at a new
// recognition request, so listening starts at once and the first word is
// not lost. Nothing is recognized or sent unless the button is held.
//
// Voice mode follows the system's audio route. CarPlay, Bluetooth, AirPods
// and wired headphones keep the bot's voice; only the phone's earpiece is
// swapped for the speaker (`VoiceRoute`). A route change mid-conversation
// re-checks that, and restarts the engine if the new route changed the mic.
import AVFoundation
import CompanionCore
import os
import Speech

private let log = Logger(subsystem: "com.chibitek.atomic.companion", category: "voice-route")

final class WalkieMic: @unchecked Sendable {
    enum Failure: Error { case noInput }

    private let queue = DispatchQueue(label: "com.openmausbot.walkie.mic")
    private let lock = NSLock()
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var observers: [NSObjectProtocol] = []
    // removeTap on a node with no tap is an exception, not a no-op.
    private var tapped = false
    /// Smoothed input loudness, 0...1, for the voice mode animation.
    private var smoothedLevel: Float = 0

    /// How loud the mic is right now, 0...1. Safe from any thread.
    var level: Float {
        lock.lock(); defer { lock.unlock() }
        return smoothedLevel
    }

    /// Set up the session and start the engine. Safe to call again.
    func warm() async throws {
        try await configure(category: .playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP])
    }

    /// Set up for full-duplex talk. VoiceChat mode turns on the system's
    /// acoustic echo cancellation, so the recognizer hears you instead of
    /// the bot. Output follows the system route, with the earpiece moved to
    /// the speaker like a speakerphone call. Other audio, like music in the
    /// car, is ducked rather than mixed at full volume. Safe to call again.
    func warmForConversation() async throws {
        try await configure(
            category: .playAndRecord,
            mode: .voiceChat,
            options: [.duckOthers, .allowBluetoothHFP, .allowBluetoothA2DP]
        )
    }

    private func configure(category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            queue.async {
                do {
                    if self.engine?.isRunning == true { return done.resume() }
                    let session = AVAudioSession.sharedInstance()
                    // Play-and-record once, so speaking a reply and listening
                    // again never reconfigures the session between them.
                    try session.setCategory(category, mode: mode, options: options)
                    try session.setActive(true)
                    if mode == .voiceChat {
                        // VoiceChat picks the earpiece when nothing else is
                        // connected. Only then move to the speaker.
                        self.followRoute(session, reason: "start")
                        self.observeRoute()
                    }
                    let engine = AVAudioEngine()
                    try self.tap(engine)
                    self.engine = engine
                    done.resume()
                } catch {
                    done.resume(throwing: error)
                }
            }
        }
    }

    /// Point the engine's input at `feed` and start it. Runs on `queue`.
    private func tap(_ engine: AVAudioEngine) throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0 else { throw Failure.noInput }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            self?.feed(buffer)
        }
        tapped = true
        engine.prepare()
        try engine.start()
    }

    private func untap(_ engine: AVAudioEngine) {
        if tapped { engine.inputNode.removeTap(onBus: 0) }
        tapped = false
    }

    /// Re-check the output on every route change, and restart the engine
    /// when the new route stopped it (AirPods or the car's mic bring a new
    /// input format, and the engine stops itself when that happens).
    private func observeRoute() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            let reason = raw.flatMap(AVAudioSession.RouteChangeReason.init(rawValue:))
            // Our own override lands here too; it needs no answer.
            guard reason != .override else { return }
            self?.queue.async {
                guard let self, self.engine != nil else { return }
                self.followRoute(AVAudioSession.sharedInstance(), reason: "change \(raw ?? 0)")
            }
        })
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] note in
            self?.queue.async {
                guard let self, let engine = self.engine, note.object as? AVAudioEngine === engine, !engine.isRunning else { return }
                self.untap(engine)
                do {
                    try self.tap(engine)
                    log.info("mic restarted on new route")
                } catch {
                    log.error("mic restart failed: \(error.localizedDescription, privacy: .public)")
                }
            }
        })
    }

    /// Apply `VoiceRoute` to the session's current outputs. Runs on `queue`.
    private func followRoute(_ session: AVAudioSession, reason: String) {
        let ports = session.currentRoute.outputs.map { output -> String in
            switch output.portType {
            case .builtInReceiver: VoiceRoute.receiverPort
            case .builtInSpeaker: VoiceRoute.speakerPort
            default: output.portType.rawValue
            }
        }
        let decision = VoiceRoute.output(for: ports)
        do {
            switch decision {
            case .speaker: try session.overrideOutputAudioPort(.speaker)
            case .system: try session.overrideOutputAudioPort(.none)
            case .keep: break
            }
        } catch {
            log.error("route override failed: \(error.localizedDescription, privacy: .public)")
        }
        let inputs = session.currentRoute.inputs.map(\.portType.rawValue)
        let now = session.currentRoute.outputs.map(\.portType.rawValue)
        log.info("\(reason, privacy: .public): out \(ports, privacy: .public) -> \(String(describing: decision), privacy: .public), now out \(now, privacy: .public) in \(inputs, privacy: .public)")
    }

    /// Stop the engine and give the audio session back.
    func cool() {
        route(nil)
        queue.async {
            self.observers.forEach(NotificationCenter.default.removeObserver)
            self.observers = []
            if let engine = self.engine {
                self.untap(engine)
                engine.stop()
            }
            self.engine = nil
            let session = AVAudioSession.sharedInstance()
            try? session.overrideOutputAudioPort(.none)
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// Where captured audio goes; nil drops it.
    func route(_ request: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        self.request = request
        lock.unlock()
    }

    private func feed(_ buffer: AVAudioPCMBuffer) {
        let loudness = Self.loudness(of: buffer)
        lock.lock()
        let request = self.request
        // Rise fast, fall slowly, so the animation follows speech smoothly.
        smoothedLevel = loudness > smoothedLevel ? loudness : smoothedLevel * 0.85 + loudness * 0.15
        lock.unlock()
        request?.append(buffer)
    }

    /// RMS of the first channel mapped from roughly -50...-10 dBFS to 0...1.
    private static func loudness(of buffer: AVAudioPCMBuffer) -> Float {
        guard let data = buffer.floatChannelData, buffer.frameLength > 0 else { return 0 }
        let samples = data[0]
        let count = Int(buffer.frameLength)
        var sum: Float = 0
        for i in 0..<count { sum += samples[i] * samples[i] }
        let rms = (sum / Float(count)).squareRoot()
        guard rms > 0 else { return 0 }
        let db = 20 * log10(rms)
        return min(1, max(0, (db + 50) / 40))
    }
}

/// Plays one clip of speech audio and returns when it has finished.
@MainActor
final class WalkiePlayer: NSObject, AVAudioPlayerDelegate {
    private var player: AVAudioPlayer?
    private var waiter: CheckedContinuation<Void, Never>?

    func play(_ audio: Data) async throws {
        let player = try AVAudioPlayer(data: audio)
        player.delegate = self
        player.prepareToPlay()
        self.player = player
        await withCheckedContinuation { continuation in
            waiter = continuation
            if !player.play() { finish() }
        }
    }

    func stop() {
        player?.stop()
        player = nil
        finish()
    }

    private func finish() {
        waiter?.resume()
        waiter = nil
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let id = ObjectIdentifier(player)
        Task { @MainActor in self.finished(id) }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        let id = ObjectIdentifier(player)
        Task { @MainActor in self.finished(id) }
    }

    private func finished(_ id: ObjectIdentifier) {
        guard let player, ObjectIdentifier(player) == id else { return }
        self.player = nil
        finish()
    }
}
