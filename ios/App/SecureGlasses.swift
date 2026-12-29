// The encrypted conversation with one pair of glasses. Same as in chibi-glasses, except that Atomic can have several pairs.
import CompanionCore
import CryptoKit
import Foundation

/// The encrypted conversation with one pair of glasses: pairing, reconnecting, sending whole messages.
@MainActor final class SecureGlasses {
    enum Event {
        case searching, step(String), code(String), open, closed, control(Data), audio(Data), photo(Data)
        /// There is room to send more sound.
        case ready
        case problem(Problem)
    }
    enum Problem: Equatable { case radio(String), otherIPhone, forgotten, notSaved, outdated }

    /// Who the glasses are, and the key only they and this iPhone have.
    private struct Pairing: Codable {
        let glasses: Data
        let key: Data
    }

    private let item: String
    private let radio: GlassesRadio
    private let onEvent: (Event) -> Void
    private var link = SecureLink()
    private var pairing: Pairing?
    private var sentSize = 0
    private(set) var isPairing = false
    private var newGlasses = Data()
    private var patience: Task<Void, Never>?
    /// The glasses hang up on a key they do not know.
    private var resuming = false
    private var refusals = 0

    init(slot: String, onEvent: @escaping (Event) -> Void) {
        item = "glasses-link.\(slot)"
        #if targetEnvironment(simulator)
        radio = SocketRadio()
        #else
        radio = BluetoothRadio(slot: slot)
        #endif
        self.onEvent = onEvent
        radio.onEvent = { [weak self] in self?.handle($0) }
    }

    var isOpen: Bool { link.isOpen }
    /// Little enough waiting that sound stays ahead without piling up.
    var hasRoom: Bool { link.isOpen && radio.backlog < 2048 }

    func start(pairing: Bool) {
        isPairing = pairing
        radio.start()
    }
    func stop() { isPairing = false; patience?.cancel(); radio.stop(); link = SecureLink() }

    func send(_ kind: SecureLink.Kind, _ body: Data) { link.send(kind, body).map(run) }

    /// The person says both codes match.
    func confirm() {
        guard let (root, event) = link.confirm() else { return }
        let new = Pairing(glasses: newGlasses, key: root.withUnsafeBytes { Data($0) })
        do { try Keychain.save(String(decoding: JSONEncoder().encode(new), as: UTF8.self), for: item) }
        catch { onEvent(.problem(.notSaved)); radio.drop(skipping: false); return }
        pairing = new
        isPairing = false
        run(event)
    }
    func refuse() { isPairing = false; radio.drop(skipping: true) }

    func forget() {
        stop()
        pairing = nil
        Keychain.remove(item)
    }

    private func saved() -> Pairing? {
        if pairing == nil { pairing = (try? Keychain.token(for: item)).flatMap { try? JSONDecoder().decode(Pairing.self, from: Data($0.utf8)) } }
        return pairing
    }

    private func handle(_ event: GlassesRadioEvent) {
        switch event {
        case .searching: onEvent(.searching)
        case let .step(text): onEvent(.step(text))
        case let .unavailable(reason): onEvent(.problem(.radio(reason)))
        case .joined:
            link = SecureLink()
            sentSize = 0
            wait(15)
        case .left:
            patience?.cancel()
            link = SecureLink()
            onEvent(.closed)
            if resuming {
                resuming = false
                refusals += 1
                if refusals == 3 { onEvent(.problem(.otherIPhone)) }
            }
        case .idle: if link.isOpen { onEvent(.ready) }
        case let .bytes(data):
            do { try link.received(data).forEach(run) }
            catch {
                trace("link refused: \(error)")
                if error as? SecureLink.Failure == .version { onEvent(.problem(.outdated)) }
                radio.drop(skipping: !link.isOpen)
            }
        }
    }

    /// Someone who connects and then says nothing must not hold the link.
    private func wait(_ seconds: Double) {
        patience?.cancel()
        patience = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, !self.link.isOpen else { return }
            trace("handshake took too long")
            self.radio.drop(skipping: false)
        }
    }

    private func run(_ event: SecureLink.Event) {
        switch event {
        case let .send(data): radio.send(data)
        case let .hello(glasses, offersPairing): meet(glasses, offersPairing)
        case let .code(digits): wait(120); onEvent(.code(digits))
        case .open:
            patience?.cancel()
            resuming = false; refusals = 0
            isPairing = false
            onEvent(.open)
            reportSize()
        case let .message(.control, data): reportSize(); onEvent(.control(data))
        case let .message(.audio, data): onEvent(.audio(data))
        case let .message(.photo, data): onEvent(.photo(data))
        case .message: break
        }
    }

    private func meet(_ glasses: Data, _ offersPairing: Bool) {
        do {
            if offersPairing, isPairing {
                newGlasses = glasses
                try link.pair().forEach(run)
            } else if !offersPairing, let known = saved(), known.glasses == glasses {
                resuming = true
                try link.resume(root: .init(data: known.key)).forEach(run)
            } else {
                if offersPairing, saved()?.glasses == glasses { onEvent(.problem(.forgotten)) }
                else if isPairing { onEvent(.problem(.otherIPhone)) }
                trace("hung up: glasses offer pairing \(offersPairing), iPhone pairing \(isPairing)")
                radio.drop(skipping: true)
            }
        } catch { trace("handshake failed: \(error)"); radio.drop(skipping: false) }
    }

    /// iOS learns the real size a moment after connecting.
    private func reportSize() {
        guard link.isOpen, radio.pieceSize != sentSize else { return }
        sentSize = radio.pieceSize
        trace("message size \(sentSize)")
        send(.size, Data([UInt8(sentSize & 0xff), UInt8(sentSize >> 8)]))
    }
}
