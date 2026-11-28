// One take, start to finish, in chunks (phase 1.1): shortcut → microphone →
// on-device transcript → a chunk at each sentence end or pause → deterministic
// cleanup → (optional) auto-correct with the previous sentences as read-only
// context → insert. Partial words only ever show in the bubble near the
// caret. Typed chunks are never rewritten; Cmd+Z removes the last one; a
// change of app pauses typing until the person comes back.
// Everything runs on the main thread except audio buffers and engine work.
// Transcripts are never logged, stored or sent anywhere except to Atomic for
// auto-correct, which Atomic keeps on this Mac unless the person opted in to
// their subscriptions and HIPAA mode is off.
import AppKit
import AVFoundation
import DictationCore

@MainActor
final class Controller {
    private let bridge: BridgeClient
    private let hud = HUD()
    private let capture = AudioCapture()
    private let inserter = Inserter()
    private var hotkeys: Hotkeys!
    private var config = HelperConfig(enabled: false)
    private var session = TakeSession()
    private var transcriber: TakeTranscriber?
    private var buffers: PendingBuffers?
    private var takeApp: (bundleId: String?, name: String)?
    private var hotkeyError: String?
    /// The chord is let go while an app with dictation off is in front.
    private var passingThrough = false
    private var passThroughObserver: NSObjectProtocol?
    private var availability = EngineAvailability(appleSupported: false, appleInstalled: false, parakeetSupported: true, parakeetInstalled: false)
    private var download: (engine: EngineKind, fraction: Double)?
    private var lastError: String?
    private var lastStatus: [String: Any] = [:]
    private var commands: CommandRouter = NoCommandRouter()

    init(bridge: BridgeClient) {
        self.bridge = bridge
        hotkeys = Hotkeys { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
        }
        bridge.onConnected = { [weak self] in
            MainActor.assumeIsolated {
                self?.bridge.send("hello", ["version": Self.version, "os": ProcessInfo.processInfo.operatingSystemVersionString])
                self?.sendStatus(force: true)
            }
        }
        bridge.onMessage = { [weak self] type, body in
            MainActor.assumeIsolated { self?.receive(type, body) }
        }
        bridge.onAbandoned = { NSApp.terminate(nil) }
        Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sendStatus() }
        }
        Task { await refreshAvailability() }
        passThroughObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            MainActor.assumeIsolated { self?.syncPassThrough(frontmost: app?.bundleIdentifier) }
        }
    }

    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev" }

    private var strings: [String: String] { config.strings }

    // MARK: - messages from Atomic

    private func receive(_ type: String, _ body: [String: Any]) {
        switch type {
        case "config":
            if let next = BridgeMessage.config(from: body) { apply(next) }
        case "requestPermission":
            requestPermission(body["kind"] as? String)
        case "downloadEngine":
            if let raw = body["engine"] as? String, let engine = EngineKind(rawValue: raw) { startDownload(engine) }
        case "quit":
            NSApp.terminate(nil)
        default:
            break
        }
    }

    private func apply(_ next: HelperConfig) {
        let previous = config
        config = next
        if !next.enabled {
            if session.phase == .recording { cancelTake() }
            hotkeys.unregister()
            hotkeyError = nil
            passingThrough = false
        } else if !previous.enabled || previous.hotkey != next.hotkey || hotkeyError != nil {
            passingThrough = false
            hotkeyError = hotkeys.register(next.hotkey).map(Self.describe)
        }
        syncPassThrough()
        if previous.locale != next.locale || previous.engine != next.engine || previous.enabled != next.enabled {
            Task { await refreshAvailability() }
        }
        sendStatus(force: true)
    }

    /// Hold or let go of the chord for the app in front (DictationCore
    /// HotkeyPassThrough): in an app the person turned dictation off for, the
    /// app's own Cmd+D (Bookmark, Duplicate) works again.
    private func syncPassThrough() {
        syncPassThrough(frontmost: NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
    }

    private func syncPassThrough(frontmost: String?) {
        guard config.enabled, config.hotkey.kind == .chord, hotkeyError == nil else { return }
        let hold = HotkeyPassThrough.shouldHold(config, frontmost: frontmost, takeRunning: session.phase != .idle)
        if hold, passingThrough {
            passingThrough = false
            hotkeyError = hotkeys.holdChord(config.hotkey).map(Self.describe)
            sendStatus(force: true)
        } else if !hold, !passingThrough {
            passingThrough = true
            hotkeys.releaseChord()
            sendStatus(force: true)
        }
    }

    private static func describe(_ error: Hotkeys.RegistrationError) -> String {
        switch error {
        case .taken: return "taken"
        case .inputMonitoringDenied: return "input-monitoring"
        case .failed(let status): return "failed-\(status)"
        }
    }

    private func requestPermission(_ kind: String?) {
        switch kind {
        case "microphone":
            Permissions.requestMicrophone { [weak self] _ in self?.sendStatus(force: true) }
        case "accessibility":
            Permissions.requestAccessibility()
        case "inputMonitoring":
            Permissions.requestInputMonitoring()
            // the tap can only be created after the grant
            if config.enabled, config.hotkey.kind == .rightOption { hotkeyError = hotkeys.register(config.hotkey).map(Self.describe) }
        default:
            break
        }
        sendStatus(force: true)
    }

    // MARK: - status

    private var locale: Locale { config.locale.map(Locale.init(identifier:)) ?? Locale.current }

    private func refreshAvailability() async {
        var next = availability
        next.parakeetSupported = true // the helper is built for Apple silicon only
        next.parakeetInstalled = ParakeetSession.installed()
        if #available(macOS 26.0, *) {
            next.appleSupported = await AppleTranscriber.supportedLocale(locale) != nil
            next.appleInstalled = next.appleSupported ? await AppleTranscriber.installed(locale: locale) : false
        }
        availability = next
        // Apple's model is small and managed by macOS: fetch it without asking
        // whenever Apple's engine is the one to use (auto or chosen).
        if next.appleSupported, !next.appleInstalled, config.engine != .parakeet, download == nil { startDownload(.apple) }
        // Load Parakeet onto the Neural Engine now, not on the first take.
        if config.enabled, case .use(.parakeet) = EnginePolicy.decide(config.engine, next) {
            Task.detached { try? await ParakeetSession.shared.warm() }
        }
        sendStatus(force: true)
    }

    private func startDownload(_ engine: EngineKind) {
        guard download == nil else { return }
        download = (engine, 0)
        sendStatus(force: true)
        let locale = self.locale
        Task { [weak self] in
            let progress: @Sendable (Double) -> Void = { fraction in
                Task { @MainActor in
                    guard let self, self.download?.engine == engine else { return }
                    self.download = (engine, fraction)
                    self.sendStatus()
                }
            }
            var failure: String?
            do {
                switch engine {
                case .apple:
                    if #available(macOS 26.0, *) { try await AppleTranscriber.install(locale: locale, progress: progress) }
                case .parakeet:
                    try await ParakeetSession.download(progress: progress)
                    try await ParakeetSession.shared.warm()
                }
            } catch {
                failure = error.localizedDescription
            }
            await MainActor.run {
                guard let self else { return }
                self.download = nil
                if let failure {
                    self.lastError = "download-failed"
                    self.bridge.send("error", ["code": "download-failed", "engine": engine.rawValue, "message": failure])
                }
            }
            await self?.refreshAvailability()
        }
    }

    private func engineStatus() -> [String: Any] {
        var status: [String: Any] = [
            "apple": ["supported": availability.appleSupported, "installed": availability.appleInstalled],
            "parakeet": ["supported": availability.parakeetSupported, "installed": availability.parakeetInstalled],
        ]
        switch EnginePolicy.decide(config.engine, availability) {
        case .use(let kind): status["active"] = kind.rawValue
        case .needsDownload(let kind): status["needsDownload"] = kind.rawValue
        case .unsupported: status["unsupported"] = true
        }
        if let download { status["downloading"] = ["engine": download.engine.rawValue, "fraction": download.fraction] }
        return status
    }

    private func sendStatus(force: Bool = false) {
        var hotkey: [String: Any] = ["registered": config.enabled && hotkeyError == nil && !passingThrough]
        if let hotkeyError { hotkey["error"] = hotkeyError }
        if passingThrough { hotkey["passThrough"] = true }
        var status: [String: Any] = [
            "phase": session.phase.rawValue,
            "permissions": Permissions.snapshot(),
            "engine": engineStatus(),
            "hotkey": hotkey,
        ]
        if let lastError { status["lastError"] = lastError }
        if !force, NSDictionary(dictionary: status).isEqual(to: lastStatus) { return }
        lastStatus = status
        bridge.send("status", status)
    }

    // MARK: - takes

    private var segmenter = ChunkSegmenter()
    private var ledger = ChunkLedger()
    private var focusGuard = FocusGuard(sessionBundleId: nil)
    private var vad = EnergyVAD()
    /// Chunks committed but not typed yet, in order (cleanup runs ahead).
    private var commitQueue: Task<Void, Never>?
    /// Chunks heard while another app had focus: put on the clipboard when
    /// the person returns or the take ends, never typed on their behalf.
    private var heldWhilePaused: [String] = []
    private var sessionGeneration = 0
    private var characters = 0
    private var correctedChunks = 0
    private var undoUntil: Date?
    private var focusObserver: NSObjectProtocol?

    private func handle(_ event: Hotkeys.Event) {
        let now = ProcessInfo.processInfo.systemUptime
        let mode = config.hotkey.triggerMode
        let action: TakeAction
        switch event {
        case .down: action = session.keyDown(at: now, mode: mode)
        case .up: action = session.keyUp(at: now, mode: mode)
        case .escape: action = session.escape(at: now)
        case .undo:
            undoLastChunk()
            return
        }
        switch action {
        case .start: beginTake()
        case .stop: endTake()
        case .cancel: cancelTake()
        case .discardTooShort:
            stopRecording()
            discardTranscriber()
            hud.show(HudText.tooShort.text(strings), hideAfter: 1.5)
        case .ignore:
            if event == .down, session.phase == .finishing { hud.show(HudText.busy.text(strings), hideAfter: 1.5) }
        }
        sendStatus()
    }

    private func fail(_ text: HudText, code: String, values: [String: String] = [:]) {
        session.failedToStart()
        lastError = code
        hud.anchor = nil
        hud.show(text.text(strings, values), tone: .error, hideAfter: 6)
        bridge.send("error", ["code": code])
        sendStatus(force: true)
    }

    private func beginTake() {
        let front = NSWorkspace.shared.frontmostApplication
        let app = (bundleId: front?.bundleIdentifier, name: front?.localizedName ?? "this app")
        guard config.allows(bundleId: app.bundleId) else {
            return fail(.appDisabled, code: "app-disabled", values: ["app": app.name])
        }
        switch Permissions.microphone() {
        case .granted: break
        case .notDetermined:
            session.failedToStart()
            Permissions.requestMicrophone { [weak self] _ in self?.sendStatus(force: true) }
            return
        case .denied:
            return fail(.micDenied, code: "microphone-denied")
        }
        let kind: EngineKind
        switch EnginePolicy.decide(config.engine, availability) {
        case .use(let engine): kind = engine
        case .needsDownload:
            if let download { return fail(.engineDownloading, code: "engine-downloading", values: ["percent": String(Int(download.fraction * 100))]) }
            return fail(.engineDownload, code: "engine-missing")
        case .unsupported:
            return fail(.engineUnsupported, code: "engine-unsupported")
        }
        let next: TakeTranscriber
        if kind == .apple, #available(macOS 26.0, *) {
            next = AppleTranscriber(locale: locale, vocabulary: config.vocabulary)
        } else {
            next = ParakeetTranscriber(timing: config.chunkTiming)
        }
        let pending = PendingBuffers()
        let format: AVAudioFormat
        do {
            format = try capture.inputFormat()
            try capture.start { [weak self] buffer in
                pending.push(buffer)
                // voice activity for chunk boundaries, measured on the audio thread
                guard let data = buffer.floatChannelData else { return }
                let rms = EnergyVAD.rms(UnsafeBufferPointer(start: data[0], count: Int(buffer.frameLength)))
                Task { @MainActor in self?.voice(rms: rms, for: next) }
            }
        } catch {
            return fail(.engineFailed, code: "microphone-failed", values: ["reason": "the microphone did not start"])
        }
        sessionGeneration += 1
        transcriber = next
        buffers = pending
        takeApp = app
        lastError = nil
        segmenter = ChunkSegmenter(timing: config.chunkTiming)
        ledger = ChunkLedger()
        focusGuard = FocusGuard(sessionBundleId: app.bundleId)
        vad = EnergyVAD()
        heldWhilePaused = []
        characters = 0
        correctedChunks = 0
        commitQueue = nil
        hotkeys.setEscapeEnabled(true)
        hotkeys.setUndoEnabled(true)
        watchFocus()
        hud.anchor = inserter.caretRect()
        showBubble()
        let events = TranscriberEvents(
            volatile: { [weak self] text in Task { @MainActor in self?.volatile(text, for: next) } },
            final: { [weak self] text in Task { @MainActor in self?.finalized(text, for: next) } }
        )
        Task { [weak self] in
            do {
                try await next.start(inputFormat: format, events: events)
                pending.attach(next)
            } catch {
                await MainActor.run {
                    guard let self, self.transcriber === next else { return }
                    self.stopRecording()
                    self.transcriber = nil
                    self.endSessionChrome()
                    self.fail(.engineFailed, code: "engine-failed", values: ["reason": error.localizedDescription])
                }
            }
        }
    }

    // MARK: chunk events (main thread)

    private func voice(rms: Float, for source: TakeTranscriber) {
        guard transcriber === source, session.phase == .recording else { return }
        let speaking = vad.speaking(rms: rms)
        let now = ProcessInfo.processInfo.systemUptime
        perform(segmenter.voice(at: now, speaking: speaking))
        if session.audio(at: now, speaking: speaking, mode: config.hotkey.triggerMode) == .stop {
            endTake()
            sendStatus()
        }
    }

    private func volatile(_ text: String, for source: TakeTranscriber) {
        guard transcriber === source, session.phase != .idle else { return }
        segmenter.volatile(text)
        showBubble()
    }

    private func finalized(_ text: String, for source: TakeTranscriber) {
        guard transcriber === source, session.phase != .idle else { return }
        perform(segmenter.finalized(text, at: ProcessInfo.processInfo.systemUptime))
        showBubble()
    }

    private func perform(_ actions: [SegmenterAction]) {
        for action in actions {
            switch action {
            case .commit(let text, _): commit(text)
            case .requestFinalize: transcriber?.finalizeNow()
            }
        }
    }

    /// The bubble: what is being heard right now, never what was typed.
    private func showBubble() {
        guard session.phase == .recording || session.phase == .finishing else { return }
        if focusGuard.paused {
            hud.show(HudText.pausedOtherApp.text(strings, ["app": takeApp?.name ?? ""]), tone: .error, recording: true)
            return
        }
        let bubble = BubbleModel.make(pending: segmenter.pending, volatile: segmenter.volatile, paused: false)
        let idle = (config.hipaa ? HudText.listeningHipaa : HudText.listening).text(strings)
        hud.show(bubble.text.isEmpty ? idle : bubble.tail(), recording: session.phase == .recording)
    }

    // MARK: committing chunks, in order

    /// Clean, correct and type one chunk after the ones before it.
    private func commit(_ raw: String) {
        guard let app = takeApp else { return }
        let generation = sessionGeneration
        // heard while another app was in front: held even if they return
        // before its cleanup finishes
        let heardAway = focusGuard.paused
        let previous = commitQueue
        commitQueue = Task { [weak self] in
            await previous?.value
            await self?.typeChunk(raw, app: app, generation: generation, heardAway: heardAway)
        }
    }

    private func typeChunk(_ raw: String, app: (bundleId: String?, name: String), generation: Int, heardAway: Bool) async {
        guard generation == sessionGeneration else { return }
        if ChunkJoiner.isScratchThat(raw) {
            undoLastChunk()
            return
        }
        let local = DeterministicCleaner.process(raw, vocabulary: config.vocabulary)
        var text = local.text
        // Phase 2 hook: "Chibi, ..." instructions, per chunk. Off in phase 1.
        let split = WakePhrase.split(text, enabled: false)
        for instruction in split.instructions {
            commands.route(instruction: instruction, context: CommandContext(bundleId: app.bundleId, appName: app.name))
        }
        text = split.dictation
        guard !text.isEmpty else { return }
        let context = ledger.context().map { $0.trimmingCharacters(in: .whitespaces) }
        text = ChunkJoiner.continuing(text, after: context.last)
        if config.autoCorrect, bridge.connected {
            let reply = await bridge.cleanup(text, context: context, app: ["bundleId": app.bundleId ?? "", "name": app.name],
                                             budget: Double(config.cleanupBudgetMs) / 1_000)
            guard generation == sessionGeneration else { return }
            if let reply {
                let own = ChunkContextGuard.stripEcho(reply.text, context: context)
                if case .accepted(let better) = CleanupGuard.check(input: text, output: own) {
                    if better != text { correctedChunks += 1 }
                    text = ChunkJoiner.continuing(better, after: context.last)
                }
            }
        }
        if heardAway || focusGuard.paused {
            heldWhilePaused.append(text)
            return
        }
        await insert(text, app: app)
    }

    private func insert(_ text: String, app: (bundleId: String?, name: String)) async {
        let outcome = await inserter.insert(text, bundleId: app.bundleId)
        if outcome.refusal != nil {
            lastError = "secure-field"
            hud.show(HudText.secureField.text(strings), tone: .error, hideAfter: 4)
            bridge.send("error", ["code": "secure-field"])
            return
        }
        if outcome.copiedOnly {
            let accessibility = Permissions.accessibility() == .granted
            lastError = accessibility ? "paste-failed" : "accessibility-denied"
            hud.show(accessibility ? HudText.pasteFailed.text(strings, ["app": app.name]) : HudText.accessibilityDenied.text(strings),
                     tone: .error, hideAfter: 7)
            bridge.send("error", ["code": lastError!])
            return
        }
        // append-only: the ledger is never edited, only extended or undone from the end
        ledger.append(InsertedChunk(text: outcome.inserted ?? text, bundleId: app.bundleId, location: outcome.location,
                                    method: outcome.method ?? .paste))
        characters += text.count
        undoUntil = Date().addingTimeInterval(30)
        // the caret moved: the bubble follows it
        hud.anchor = inserter.caretRect() ?? hud.anchor
        showBubble()
    }

    // MARK: undo, focus

    /// Cmd+Z during a session (or within 30 s of its last chunk, in the same
    /// app): remove the last chunk only. Anything else goes to the app.
    private func undoLastChunk() {
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        let plan = ledger.undoPlan(currentValue: inserter.focusedValue(), focusedBundleId: front)
        switch plan {
        case .removeRange(let location, let length):
            if inserter.removeRange(location: location, length: length) {
                ledger.didUndoLast()
                hud.show(HudText.undone.text(strings), hideAfter: 1.5)
            } else {
                forwardUndo()
                ledger.didUndoLast()
            }
        case .appUndo:
            forwardUndo()
            ledger.didUndoLast()
            hud.show(HudText.undone.text(strings), hideAfter: 1.5)
        case .nothing:
            forwardUndo()
        }
        if session.phase == .idle, ledger.chunks.isEmpty { hotkeys.setUndoEnabled(false) }
    }

    /// Post Cmd+Z to the app without catching it ourselves.
    private func forwardUndo() {
        let wasEnabled = hotkeys.undoEnabled
        hotkeys.setUndoEnabled(false)
        inserter.postUndo()
        if wasEnabled {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
                guard let self, self.undoWindowOpen else { return }
                self.hotkeys.setUndoEnabled(true)
            }
        }
    }

    private var undoWindowOpen: Bool {
        session.phase != .idle || (undoUntil.map { Date() < $0 } ?? false) && !ledger.chunks.isEmpty
    }

    private func watchFocus() {
        if let focusObserver { NSWorkspace.shared.notificationCenter.removeObserver(focusObserver) }
        focusObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            MainActor.assumeIsolated { self?.focusMoved(to: app?.bundleIdentifier) }
        }
    }

    private func focusMoved(to bundleId: String?) {
        let sessionLive = session.phase != .idle
        // after the session, Cmd+Z belongs to whatever app is in front
        if !sessionLive, bundleId != takeApp?.bundleId { hotkeys.setUndoEnabled(false) }
        guard sessionLive else { return }
        switch focusGuard.focusChanged(to: bundleId) {
        case .pause:
            hotkeys.setUndoEnabled(false)
            showBubble()
        case .resume:
            hotkeys.setUndoEnabled(true)
            hud.anchor = inserter.caretRect() ?? hud.anchor
            showBubble()
            // after the chunks already in cleanup are held too
            let generation = sessionGeneration
            let previous = commitQueue
            commitQueue = Task { [weak self] in
                await previous?.value
                self?.releaseHeld(generation: generation)
            }
        case .none:
            break
        }
    }

    /// Words heard while away may be the other app's audio: they go on the
    /// clipboard for the person to paste if they are theirs, instead of a
    /// burst typed at once.
    private func releaseHeld(generation: Int) {
        guard generation == sessionGeneration, !focusGuard.paused, !heldWhilePaused.isEmpty, let app = takeApp else { return }
        inserter.copyToClipboard(heldWhilePaused.joined(separator: " "))
        heldWhilePaused = []
        hud.show(HudText.pausedHeldText.text(strings, ["app": app.name]), tone: .error, recording: session.phase == .recording, hideAfter: 7)
    }

    private func endSessionChrome() {
        hotkeys.setEscapeEnabled(false)
        syncPassThrough()
        if !undoWindowOpen { hotkeys.setUndoEnabled(false) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 31) { [weak self] in
            guard let self, self.session.phase == .idle, !self.undoWindowOpen else { return }
            self.hotkeys.setUndoEnabled(false)
        }
    }

    // MARK: stopping

    private func stopRecording() {
        capture.stop()
        hotkeys.setEscapeEnabled(session.phase != .idle)
    }

    private func discardTranscriber() {
        let current = transcriber
        transcriber = nil
        buffers = nil
        sessionGeneration += 1
        endSessionChrome()
        Task { await current?.cancel() }
    }

    /// Esc: what is not typed yet is dropped. Typed chunks stay as they are.
    private func cancelTake() {
        capture.stop()
        discardTranscriber()
        hud.anchor = nil
        hud.show(HudText.cancelled.text(strings), hideAfter: 1.5)
    }

    private func endTake() {
        stopRecording()
        guard let current = transcriber, let app = takeApp else {
            session.finished()
            return
        }
        showBubble()
        Task { [weak self] in
            var failure: Error?
            do { _ = try await current.finish() } catch { failure = error }
            // finals from finish() hop to the main actor; let them land first
            try? await Task.sleep(nanoseconds: 80_000_000)
            await self?.complete(failure: failure, transcriber: current, app: app)
        }
    }

    private func complete(failure: Error?, transcriber current: TakeTranscriber, app: (bundleId: String?, name: String)) async {
        guard transcriber === current, session.phase == .finishing else { return }
        perform(segmenter.finish())
        await commitQueue?.value
        guard transcriber === current else { return }
        transcriber = nil
        buffers = nil
        session.finished()
        endSessionChrome()
        if let failure, ledger.chunks.isEmpty {
            lastError = "engine-failed"
            hud.show(HudText.engineFailed.text(strings, ["reason": failure.localizedDescription]), tone: .error, hideAfter: 6)
            bridge.send("error", ["code": "engine-failed"])
        } else if !heldWhilePaused.isEmpty {
            // the take ended in another app: never type there, keep the words
            inserter.copyToClipboard(heldWhilePaused.joined(separator: " "))
            heldWhilePaused = []
            hud.show(HudText.pausedHeldText.text(strings, ["app": app.name]), tone: .error, hideAfter: 7)
        } else if ledger.chunks.isEmpty, lastError == nil {
            hud.show(HudText.nothingHeard.text(strings), tone: .error, hideAfter: 3)
        } else if lastError == nil {
            hud.hide()
        }
        sendStatus(force: true)
        // What Atomic learns about a take: never its words.
        bridge.send("take", [
            "app": ["bundleId": app.bundleId ?? "", "name": app.name],
            "characters": characters,
            "chunks": ledger.chunks.count,
            "corrected": correctedChunks > 0,
        ])
    }
}

/// Audio that arrives before the engine is ready is held, then replayed, so
/// the first words of a take are never cut off while the model warms up.
final class PendingBuffers: @unchecked Sendable {
    private let lock = NSLock()
    private var held: [AVAudioPCMBuffer] = []
    private weak var target: TakeTranscriber?
    private var attached = false

    func push(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        if attached, let target {
            lock.unlock()
            target.append(buffer)
            return
        }
        // about 60 s at 48 kHz in 4096-frame buffers: plenty for a warm-up
        if held.count < 700, let copy = buffer.copy() as? AVAudioPCMBuffer { held.append(copy) }
        lock.unlock()
    }

    func attach(_ transcriber: TakeTranscriber) {
        lock.lock()
        let replay = held
        held.removeAll()
        target = transcriber
        attached = true
        lock.unlock()
        for buffer in replay { transcriber.append(buffer) }
    }
}
