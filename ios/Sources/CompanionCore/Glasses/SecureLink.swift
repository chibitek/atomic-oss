// Same as iphone/Link in chibi-glasses, whose LINK.md is the contract. Change it there first.
import CryptoKit
import Foundation

/// The iPhone's end of the encrypted link in LINK.md. Pure: bytes in, bytes and events out.
public struct SecureLink {
    public enum Kind: UInt8, Sendable { case control = 0, audio, photo, confirm, size }

    public enum Event: Equatable {
        case send(Data)
        /// The glasses say who they are. Answer with `resume` or `pair`.
        case hello(glasses: Data, pairing: Bool)
        /// Show these digits next to the ones on the lens, then call `confirm`.
        case code(String)
        case open
        case message(Kind, Data)
    }

    public enum Failure: Error, Equatable { case record, version, wrongGlasses, changed }

    private enum Step { case hello, answering, resuming(Data), pairing(Data), comparing(Data), confirmed, open }
    private static let maxRecord = 8192, keyLength = 65

    private let mine: P256.KeyAgreement.PrivateKey
    private let nonce: Data
    private var step = Step.hello
    private var hello = Data()
    private var buffer = Data()
    private var sealKey: SymmetricKey?
    private var openKey: SymmetricKey?
    private var root: SymmetricKey?
    private var sealed: UInt64 = 0
    private var opened: UInt64 = 0

    public init() { self.init(key: .init(), nonce: Data(SymmetricKey(size: .bits128).withUnsafeBytes(Array.init))) }
    init(key: P256.KeyAgreement.PrivateKey, nonce: Data) { mine = key; self.nonce = nonce }

    public var isOpen: Bool { if case .open = step { true } else { false } }

    /// Throws when the other side is not our glasses or a record was changed. The caller must disconnect.
    public mutating func received(_ bytes: Data) throws -> [Event] {
        buffer.append(bytes)
        var events: [Event] = []
        while buffer.count >= 2 {
            let length = Int(buffer[buffer.startIndex]) | Int(buffer[buffer.startIndex + 1]) << 8
            guard (1...Self.maxRecord).contains(length) else { throw Failure.record }
            guard buffer.count >= 2 + length else { break }
            let record = Data(buffer.dropFirst(2).prefix(length))
            buffer = Data(buffer.dropFirst(2 + length))
            if case let .resuming(all) = step { events += try accepted(record, all) }
            else if let openKey { events += try plain(open(record, openKey)) }
            else { events += try handshake(record) }
        }
        return events
    }

    /// Continues with the key from an earlier pairing.
    public mutating func resume(root: SymmetricKey) throws -> [Event] {
        guard case .answering = step, hello[2] == 0 else { throw Failure.record }
        let key = mine.publicKey.x963Representation
        let all = Self.sha(Data("chibi resume 2".utf8) + hello + key)
        self.root = root
        try derive(hello.suffix(Self.keyLength), salt: Self.mac(root, "salt", all))
        step = .resuming(all)
        return [frame(Data([2]) + key + Self.mac(root, "phone", all))]
    }

    public mutating func pair() throws -> [Event] {
        guard case .answering = step, hello[2] == 1 else { throw Failure.record }
        let record = Data([4]) + mine.publicKey.x963Representation + nonce
        step = .pairing(record)
        return [frame(record)]
    }

    /// The person says the digits match. Save the returned key before sending the event.
    public mutating func confirm() -> (root: SymmetricKey, event: Event)? {
        guard case .comparing = step, let root, let sealKey else { return nil }
        step = .confirmed
        return (root, frame(seal(Data([Kind.confirm.rawValue]), sealKey)))
    }

    public mutating func send(_ kind: Kind, _ body: Data) -> Event? {
        guard isOpen, let sealKey else { return nil }
        return frame(seal(Data([kind.rawValue]) + body, sealKey))
    }

    private mutating func handshake(_ record: Data) throws -> [Event] {
        switch step {
        case .hello:
            guard record.count > 11, record[0] == 1 else { throw Failure.record }
            guard record[1] == 2 else { throw Failure.version }
            guard record.count == 11 + (record[2] == 0 ? Self.keyLength : 32) else { throw Failure.record }
            hello = record
            step = .answering
            return [.hello(glasses: Data(record[3..<11]), pairing: record[2] == 1)]
        case let .pairing(mineSent):
            guard record.count == 1 + Self.keyLength + 16, record[0] == 5 else { throw Failure.record }
            guard Self.sha(record) == hello.suffix(32) else { throw Failure.wrongGlasses }
            let all = Self.sha(Data("chibi pair 2".utf8) + hello + mineSent + record)
            root = try derive(record[1..<(1 + Self.keyLength)], salt: all)
            step = .comparing(all)
            return [.code(Self.digits(all))]
        default: throw Failure.record
        }
    }

    private mutating func accepted(_ record: Data, _ all: Data) throws -> [Event] {
        guard let root, record.first == 3, HMAC<SHA256>.isValidAuthenticationCode(record.dropFirst(), authenticating: Data("glasses".utf8) + all, using: root)
        else { throw Failure.wrongGlasses }
        step = .open
        return [.open]
    }

    private mutating func plain(_ message: Data) throws -> [Event] {
        guard let first = message.first, let kind = Kind(rawValue: first) else { throw Failure.record }
        let body = Event.message(kind, Data(message.dropFirst()))
        switch step {
        case .open: return [body]
        // Their first message means the wearer confirmed too.
        case .confirmed: step = .open; return [.open, body]
        default: throw Failure.record
        }
    }

    @discardableResult
    private mutating func derive(_ theirs: Data, salt: Data) throws -> SymmetricKey {
        let secret = try mine.sharedSecretFromKeyAgreement(with: .init(x963Representation: theirs))
        func key(_ use: String) -> SymmetricKey {
            secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: Data(use.utf8), outputByteCount: 32)
        }
        sealKey = key("to glasses"); openKey = key("to phone")
        return key("root")
    }

    private static func counter(_ value: UInt64) -> AES.GCM.Nonce {
        // Twelve bytes are always a valid nonce.
        try! AES.GCM.Nonce(data: Data(count: 4) + withUnsafeBytes(of: value.bigEndian) { Data($0) })
    }
    private mutating func seal(_ message: Data, _ key: SymmetricKey) -> Data {
        defer { sealed += 1 }
        let box = try! AES.GCM.seal(message, using: key, nonce: Self.counter(sealed))
        return box.ciphertext + box.tag
    }
    private mutating func open(_ record: Data, _ key: SymmetricKey) throws -> Data {
        defer { opened += 1 }
        guard record.count > 16, let box = try? AES.GCM.SealedBox(nonce: Self.counter(opened), ciphertext: record.dropLast(16), tag: record.suffix(16)),
              let message = try? AES.GCM.open(box, using: key) else { throw Failure.changed }
        return message
    }

    private func frame(_ record: Data) -> Event { .send(Data([UInt8(record.count & 0xff), UInt8(record.count >> 8)]) + record) }
    private static func sha(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }
    private static func mac(_ key: SymmetricKey, _ use: String, _ data: Data) -> Data { Data(HMAC<SHA256>.authenticationCode(for: Data(use.utf8) + data, using: key)) }
    static func digits(_ transcript: Data) -> String {
        let value = sha(Data("code".utf8) + transcript).prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        return String(format: "%06d", Int(value % 1_000_000))
    }
}
