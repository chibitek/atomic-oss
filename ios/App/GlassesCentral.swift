// Smart glasses as one more Chibi device: turns what their encrypted link
// carries into the same events a Pocket Chibi sends.
import CompanionCore
import Foundation

/// The connection of one paired device, whatever carries it.
@MainActor protocol PocketChibiRadio: PocketChibiLink {
    /// The device that answered, once there is one.
    var peripheralID: UUID? { get }
    func search()
    /// The device answered with its hello: keep reconnecting to it from now on.
    func keep()
    func retry()
    /// Lets queued messages go out, then disconnects for good.
    func forget()
    func readSignal()
}
extension PocketChibiCentral: PocketChibiRadio {}

@MainActor final class GlassesCentral: PocketChibiRadio {
    enum Event {
        case link(PocketChibiLinkEvent)
        /// The digits both sides show while pairing. nil once they no longer count.
        case code(String?)
        /// `ended` when this pairing gave up.
        case problem(String?, ended: Bool)
    }

    let camera = GlassesCamera()
    /// The glasses change their Bluetooth address, so this only names them in the list.
    let peripheralID: UUID? = UUID()
    private let onEvent: (Event) -> Void
    private var glasses: SecureGlasses!
    private var patience: Task<Void, Never>?
    private var pace = SpeechPace()
    private var pacing: Task<Void, Never>?

    init(slot: String, isPaired: Bool, onEvent: @escaping (Event) -> Void) {
        self.onEvent = onEvent
        glasses = SecureGlasses(slot: slot) { [weak self] in self?.receive($0) }
        camera.send = { [weak self] in self?.glasses.send(.control, $0) }
        if isPaired { glasses.start(pairing: false) }
    }

    func search() {
        glasses.stop()
        onEvent(.problem(nil, ended: false))
        glasses.start(pairing: true)
        waitForGlasses()
    }
    private func waitForGlasses() {
        patience?.cancel()
        patience = Task { [weak self] in
            try? await Task.sleep(for: .seconds(120))
            guard !Task.isCancelled, let self, self.glasses.isPairing else { return }
            self.glasses.stop()
            self.onEvent(.problem(String(localized: "No glasses found. Open Chibi on them until they say Ready to pair, close Hi Rokid, then try again."), ended: true))
        }
    }
    /// The person says both show the same digits.
    func codesMatch() { patience?.cancel(); glasses.confirm() }
    func codesDiffer() {
        patience?.cancel()
        glasses.refuse()
        glasses.stop()
        onEvent(.problem(String(localized: "The codes were different, so nothing was paired. Try again."), ended: true))
    }
    func keep() { patience?.cancel() }
    func retry() {
        onEvent(.problem(nil, ended: false))
        guard !glasses.isOpen else { return }
        glasses.stop()
        glasses.start(pairing: false)
    }

    func forget() {
        patience?.cancel()
        guard glasses.isOpen else { glasses.forget(); return }
        // The glasses need the goodbye before the link closes.
        Task {
            try? await Task.sleep(for: .milliseconds(700))
            glasses.forget()
            onEvent(.link(.down))
        }
    }
    func readSignal() {}

    // MARK: - PocketChibiLink

    /// Three frames of sound.
    var audioLimit: Int { 4 + PocketChibiAudioPacket.maxFrames * (1 + Adpcm.frameBytes) }
    var canSendAudio: Bool { glasses.hasRoom && pace.wait(at: .now) == .zero }
    func send(_ message: PocketChibiPhoneMessage) { message.encoded().forEach { glasses.send(.control, $0) } }
    /// A whole answer at once fills the link until the glasses stop answering, so speech goes a little ahead of its playing.
    func sendAudio(_ packet: Data) {
        glasses.send(.audio, packet)
        pace.sent(packet.count, at: .now)
        let wait = pace.wait(at: .now)
        guard wait > .zero, pacing == nil else { return }
        pacing = Task { [weak self] in
            try? await Task.sleep(for: wait)
            self?.pacing = nil
            self?.onEvent(.link(.ready))
        }
    }

    private func receive(_ event: SecureGlasses.Event) {
        switch event {
        case .searching: if glasses.isPairing { onEvent(.code(nil)) }
        case .step: break
        case let .code(digits):
            // The link itself gives up when nobody confirms in time.
            patience?.cancel()
            onEvent(.problem(nil, ended: false))
            onEvent(.code(digits))
        case .open: onEvent(.code(nil)); onEvent(.problem(nil, ended: false)); camera.connected()
        case .closed:
            camera.disconnected()
            onEvent(.code(nil))
            onEvent(.link(.down))
            if glasses.isPairing { waitForGlasses() }
        case let .control(data):
            if camera.receive(data) { return }
            if let report = Self.microphoneReport(data) { trace("glasses microphone: \(report)"); return }
            guard let message = PocketChibiDeviceMessage.decode(data) else { return }
            if case let .hello(version, software, _) = message {
                onEvent(.link(.message(.hello(version: version, firmware: software, model: PocketChibiKnownDevice.glasses))))
            } else { onEvent(.link(.message(message))) }
        case let .audio(data): onEvent(.link(.uplink(data)))
        case let .photo(data): camera.receive(part: data)
        case .ready: onEvent(.link(.ready))
        case let .problem(problem): onEvent(.problem(Self.text(problem), ended: problem == .notSaved))
        }
    }

    /// How loud each microphone was in the last conversation: numbers only, to learn whether the glasses hear Chibi's own voice.
    private static func microphoneReport(_ data: Data) -> String? {
        struct Report: Decodable { let t: String; let text: String }
        guard let report = try? JSONDecoder().decode(Report.self, from: data), report.t == "diag" else { return nil }
        return String(report.text.prefix(300))
    }

    private static func text(_ problem: SecureGlasses.Problem) -> String {
        switch problem {
        case let .radio(reason): reason
        case .otherIPhone: String(localized: "These glasses are paired with another app or iPhone. Swipe forward on them, then tap to pair a new one.")
        case .forgotten: String(localized: "The glasses no longer know Atomic. Forget them here, then add them again.")
        case .notSaved: String(localized: "Couldn't save the pairing in this iPhone's Keychain. Unlock it and try again.")
        case .outdated: String(localized: "Chibi on the glasses and Atomic need matching versions. Update both.")
        }
    }
}

/// Speech in, frames out: Opus for Pocket Chibi, ADPCM for the glasses.
@MainActor final class PocketChibiEncoder {
    let rate: Int
    private var adpcm = Adpcm()
    private let opus: PocketChibiOpusEncoder?

    init(glasses: Bool) throws {
        rate = glasses ? PocketChibi.uplinkRate : PocketChibi.downlinkRate
        opus = glasses ? nil : try PocketChibiOpusEncoder()
    }
    func encode(_ pcm: Data) throws -> [Data] { try opus?.encode(pcm) ?? adpcm.encode(pcm) }
    func finish() throws -> [Data] { try opus?.finish() ?? adpcm.finish() }

    /// Frames in, 16-bit sound out.
    static func decoder(glasses: Bool) throws -> (Data?) -> Data {
        if glasses { return Adpcm.decode }
        return try PocketChibiOpusDecoder().decode
    }
}
