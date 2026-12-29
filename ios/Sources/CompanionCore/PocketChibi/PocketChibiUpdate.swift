// New software for Pocket Chibi, sent over whichever link is up. The contract is
// "Software updates" in docs/pocket-chibi-ble.md. The device checks Chibitek's
// signature itself; nothing here is trusted by it.
import Foundation

public struct PocketChibiUpdateFile: Equatable, Sendable {
    static let headerBytes = 136
    /// Older software can't receive updates.
    static let firstUpdatable = "0.2.0"

    public let version: String
    let header: Data
    let software: Data

    /// nil when this is not a whole update file.
    public init?(_ data: Data) {
        let data = Data(data)
        guard data.count > Self.headerBytes, data.prefix(4) == Data("PCU1".utf8) else { return nil }
        let size = data[4..<8].reversed().reduce(0) { $0 << 8 | Int($1) }
        guard size == data.count - Self.headerBytes,
              let version = String(data: data[8..<40].prefix { $0 != 0 }, encoding: .utf8), !version.isEmpty else { return nil }
        self.version = version
        header = Data(data.prefix(Self.headerBytes)); software = Data(data.dropFirst(Self.headerBytes))
    }

    public func isUpdate(for firmware: String) -> Bool {
        !firmware.isEmpty && !Self.is(firmware, before: Self.firstUpdatable) && Self.is(firmware, before: version)
    }

    public static func `is`(_ version: String, atLeast other: String) -> Bool { !version.isEmpty && !Self.is(version, before: other) }
    static func `is`(_ version: String, before other: String) -> Bool {
        version.compare(other, options: .numeric) == .orderedAscending
    }
}

public enum PocketChibiUpdateReport: Equatable, Sendable {
    /// Bytes below `upto` are welcome. `from` is where to start again after a loss.
    case receiving(upto: Int, from: Int?)
    case restarting
    case failed(reason: String)
}

/// One file on its way. It survives a lost link: the device asks for the rest when it is back.
public struct PocketChibiUpdateTransfer: Sendable {
    public let file: PocketChibiUpdateFile
    private var next = 0
    private var upto = 0

    public init(_ file: PocketChibiUpdateFile) { self.file = file }

    public var progress: Double { Double(next) / Double(file.software.count) }
    public var start: PocketChibiPhoneMessage { .update(header: file.header) }

    public mutating func receiving(upto: Int, from: Int?) {
        self.upto = min(max(self.upto, upto), file.software.count)
        if let from, from <= next { next = from }
    }

    /// At most `limit` bytes: `u32` offset, then software. nil while the device has no room.
    public mutating func nextPacket(limit: Int) -> Data? {
        let count = min(limit - 4, upto - next)
        guard count > 0 else { return nil }
        let offset = UInt32(next).littleEndian
        defer { next += count }
        return withUnsafeBytes(of: offset) { Data($0) } + file.software[next..<next + count]
    }
}
