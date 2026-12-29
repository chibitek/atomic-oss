// The secondary Wi-Fi link: who the two ends are, how records are framed, and
// which link is in use. The key protects only phone to device traffic.
import Foundation
import Security

public struct PocketChibiLinkIdentity: Codable, Equatable, Sendable {
    public let id: String
    public let key: Data
    public init(id: String, key: Data) { self.id = id; self.key = key }

    /// nil if the system cannot supply random bytes. There is no weaker fallback.
    public static func make() -> PocketChibiLinkIdentity? {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        return PocketChibiLinkIdentity(id: UUID().uuidString, key: Data(bytes))
    }
}

/// Where the identity is kept. The app uses its Keychain.
public protocol PocketChibiIdentityStore {
    /// nil only when there is none; throws when it cannot be read yet.
    func load() throws -> PocketChibiLinkIdentity?
    func save(_ identity: PocketChibiLinkIdentity) throws
    @discardableResult func remove() -> Bool
}

/// One identity per pairing: created when a pairing completes, reused on every
/// reconnect, deleted when the pairing ends.
public struct PocketChibiIdentityKeeper {
    private let store: PocketChibiIdentityStore
    private let make: () -> PocketChibiLinkIdentity?
    public init(store: PocketChibiIdentityStore, make: @escaping () -> PocketChibiLinkIdentity? = PocketChibiLinkIdentity.make) {
        self.store = store; self.make = make
    }

    public func beginPairing() throws -> PocketChibiLinkIdentity? {
        guard let fresh = make() else { return nil }
        try store.save(fresh)
        return fresh
    }
    /// A locked Keychain throws, so a restart never replaces a good identity.
    public func current() throws -> PocketChibiLinkIdentity? { try store.load() ?? beginPairing() }
    public func existing() throws -> PocketChibiLinkIdentity? { try store.load() }
    @discardableResult public func endPairing() -> Bool { store.remove() }
}

/// A record on the local connection: u8 channel, u16 little-endian length, payload.
public enum PocketChibiRecord: Equatable, Sendable {
    case control(Data), audio(Data)
    static let headerBytes = 3
    public static let maxPayload = 4096

    public var encoded: Data? {
        let (channel, payload): (UInt8, Data) = switch self {
        case let .control(data): (1, data)
        case let .audio(data): (2, data)
        }
        guard payload.count <= Self.maxPayload else { return nil }
        return Data([channel, UInt8(payload.count & 0xff), UInt8(payload.count >> 8)]) + payload
    }
}

public struct PocketChibiRecordReader: Sendable {
    public struct Oversize: Error {}
    private var buffer: [UInt8] = []
    public init() {}

    /// Every complete record in the stream so far. Throws when the connection must close.
    public mutating func add(_ data: Data) throws -> [PocketChibiRecord] {
        buffer += data
        var records: [PocketChibiRecord] = [], offset = 0
        defer { buffer.removeFirst(offset) }
        while buffer.count - offset >= PocketChibiRecord.headerBytes {
            let length = Int(buffer[offset + 1]) | Int(buffer[offset + 2]) << 8
            guard length <= PocketChibiRecord.maxPayload else { throw Oversize() }
            let start = offset + PocketChibiRecord.headerBytes
            guard buffer.count >= start + length else { break }
            let payload = Data(buffer[start..<(start + length)])
            switch buffer[offset] {
            case 1: records.append(.control(payload))
            case 2: records.append(.audio(payload))
            default: break
            }
            offset = start + length
        }
        return records
    }
}

/// Bluetooth whenever it is up, otherwise the local connection.
public struct PocketChibiLinkPreference: Equatable, Sendable {
    public private(set) var bluetooth = false
    public private(set) var lan = false
    public init() {}
    public var active: PocketChibiLinkKind? { bluetooth ? .bluetooth : lan ? .lan : nil }

    /// True when the link in use changed, which ends the turn in progress.
    public mutating func set(_ link: PocketChibiLinkKind, up: Bool) -> Bool {
        let before = active
        switch link {
        case .bluetooth: bluetooth = up
        case .lan: lan = up
        }
        return active != before
    }
}
