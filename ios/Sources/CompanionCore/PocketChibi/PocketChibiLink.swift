// What the turn code needs from a link, whichever radio carries it, and the
// Wi-Fi one: a Bonjour listener the device connects to while Atomic is open.
import Foundation
import Network
import Security

@MainActor public protocol PocketChibiLink: AnyObject {
    /// The most bytes one audio packet may take.
    var audioLimit: Int { get }
    var canSendAudio: Bool { get }
    func send(_ message: PocketChibiPhoneMessage)
    func sendAudio(_ packet: Data)
}

public enum PocketChibiLinkEvent: Sendable {
    case message(PocketChibiDeviceMessage)
    /// Speech, or a picture while one is being received.
    case uplink(Data)
    /// There is room for audio again.
    case ready
    case down
}

/// TLS 1.2 with the pairing's own key, so only the paired device can connect.
@MainActor public final class PocketChibiListener: PocketChibiLink {
    public static let serviceType = "_pocketchibi._tcp"
    public let identity: PocketChibiLinkIdentity
    private let onEvent: (PocketChibiLinkEvent) -> Void
    private var listener: NWListener?
    /// Connections that have not finished the handshake yet.
    private var waiting: [NWConnection] = []
    private var connection: NWConnection?
    private var reader = PocketChibiRecordReader()
    private var inFlight = 0

    public init(identity: PocketChibiLinkIdentity, onEvent: @escaping (PocketChibiLinkEvent) -> Void) {
        self.identity = identity; self.onEvent = onEvent
    }

    public static func parameters(_ identity: PocketChibiLinkIdentity) -> NWParameters {
        let tls = NWProtocolTLS.Options()
        let options = tls.securityProtocolOptions
        func dispatch(_ data: Data) -> dispatch_data_t { data.withUnsafeBytes { DispatchData(bytes: $0) } as dispatch_data_t }
        sec_protocol_options_add_pre_shared_key(options, dispatch(identity.key), dispatch(Data(identity.id.utf8)))
        sec_protocol_options_append_tls_ciphersuite(options, tls_ciphersuite_t(rawValue: UInt16(TLS_PSK_WITH_AES_128_GCM_SHA256))!)
        sec_protocol_options_set_min_tls_protocol_version(options, .TLSv12)
        sec_protocol_options_set_max_tls_protocol_version(options, .TLSv12)
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 5; tcp.keepaliveInterval = 5; tcp.keepaliveCount = 2
        let parameters = NWParameters(tls: tls, tcp: tcp)
        parameters.prohibitedInterfaceTypes = [.cellular]
        return parameters
    }

    public var port: UInt16? { listener?.port?.rawValue }

    /// `advertised` is off only in tests, which connect by port.
    public func start(advertised: Bool = true) throws {
        guard listener == nil else { return }
        let listener = try NWListener(using: Self.parameters(identity))
        if advertised { listener.service = NWListener.Service(name: identity.id, type: Self.serviceType) }
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated { self?.accept(connection) }
        }
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            MainActor.assumeIsolated {
                guard let self, let listener, self.listener === listener, case .failed = state else { return }
                self.stop()
            }
        }
        self.listener = listener
        listener.start(queue: .main)
    }

    public func stop() {
        listener?.cancel(); listener = nil
        waiting.forEach { $0.cancel() }; waiting = []
        close()
    }

    private func close() {
        guard let old = connection else { return }
        connection = nil
        old.cancel()
        onEvent(.down)
    }

    private func accept(_ new: NWConnection) {
        // Strangers on the network can open sockets; keep only a few waiting.
        if waiting.count >= 4 { waiting.removeFirst().cancel() }
        waiting.append(new)
        new.stateUpdateHandler = { [weak self, weak new] state in
            MainActor.assumeIsolated {
                guard let self, let new else { return }
                switch state {
                case .ready:
                    guard let index = self.waiting.firstIndex(where: { $0 === new }) else { return }
                    self.waiting.remove(at: index)
                    self.close()
                    self.connection = new
                    self.reader = PocketChibiRecordReader()
                    self.inFlight = 0
                    self.receive(new)
                case .failed, .cancelled, .waiting:
                    self.waiting.removeAll { $0 === new }
                    if self.connection === new { self.close() } else { new.cancel() }
                default: break
                }
            }
        }
        new.start(queue: .main)
    }

    private func receive(_ current: NWConnection) {
        current.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, complete, error in
            MainActor.assumeIsolated {
                guard let self, self.connection === current else { return }
                do { for record in try self.reader.add(data ?? Data()) { self.deliver(record) } }
                catch { self.close(); return }
                // Delivering a record can end the connection.
                guard self.connection === current else { return }
                if complete || error != nil { self.close() } else { self.receive(current) }
            }
        }
    }

    private func deliver(_ record: PocketChibiRecord) {
        switch record {
        case let .control(data):
            if let message = PocketChibiDeviceMessage.decode(data), message.allowed(over: .lan) { onEvent(.message(message)) }
        case let .audio(data):
            onEvent(.uplink(data))
        }
    }

    public var audioLimit: Int { 1024 }
    public var canSendAudio: Bool { connection != nil && inFlight < 8 }
    public func send(_ message: PocketChibiPhoneMessage) {
        guard message.allowed(over: .lan) else { return }
        message.encoded().forEach { write(.control($0)) }
    }
    public func sendAudio(_ packet: Data) { write(.audio(packet)) }

    private func write(_ record: PocketChibiRecord) {
        guard let current = connection, let data = record.encoded else { return }
        inFlight += 1
        current.send(content: data, completion: .contentProcessed { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.connection === current else { return }
                self.inFlight -= 1
                self.onEvent(.ready)
            }
        })
    }
}
