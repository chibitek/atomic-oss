// A picture from the device's camera. The contract is "Pictures" in
// docs/pocket-chibi-ble.md: control messages steer it, and the audio uplink
// carries its bytes.
import CryptoKit
import Foundation

/// A JPEG the device has ready.
public struct PocketChibiPhotoOffer: Equatable, Sendable, Decodable {
    public let id: UInt16
    public let bytes: Int
    public let width: Int
    public let height: Int
    /// Tells whether the picture arrived whole.
    public let sha256: Data

    public init(id: UInt16, bytes: Int, width: Int, height: Int, sha256: Data) {
        self.id = id; self.bytes = bytes; self.width = width; self.height = height; self.sha256 = sha256
    }
}

public enum PocketChibiPhotoReport: Equatable, Sendable {
    public enum Failure: String, Sendable { case damaged, tooLarge = "too_large", storage, timeout, busy, cancelled, signin }
    /// Bytes below `upto` are welcome. `from` is where to start again after a loss.
    case receiving(upto: Int, from: Int?)
    case saved
    case failed(Failure)

    var fields: [String: Any] {
        switch self {
        case let .receiving(upto, from): ["state": "receiving", "upto": upto].merging(from.map { ["from": $0] } ?? [:]) { $1 }
        case .saved: ["state": "saved"]
        case let .failed(reason): ["state": "failed", "reason": reason.rawValue]
        }
    }
}

/// One picture on its way here.
public struct PocketChibiPhotoTransfer: Sendable {
    static let maximumBytes = 512 * 1024
    static let window = 16 * 1024

    public enum Step: Equatable, Sendable { case none, report(PocketChibiPhotoReport), arrived(Data) }

    public let offer: PocketChibiPhotoOffer
    private var data = Data()
    private var upto = 0
    private var askedAgain = false

    /// Why this one cannot be taken.
    public static func problem(_ offer: PocketChibiPhotoOffer) -> PocketChibiPhotoReport.Failure? {
        if offer.bytes > maximumBytes { return .tooLarge }
        return offer.bytes > 0 && offer.sha256.count == 32 ? nil : .damaged
    }

    public init(_ offer: PocketChibiPhotoOffer) { self.offer = offer }

    public var received: Int { data.count }
    public var isWhole: Bool { data.count == offer.bytes }

    public mutating func start() -> PocketChibiPhotoReport { welcome(from: 0) }

    /// Where it stands, for a repeated offer or when nothing arrives.
    public mutating func ask() -> PocketChibiPhotoReport {
        askedAgain = true
        return welcome(from: data.count)
    }

    private mutating func welcome(from: Int?) -> PocketChibiPhotoReport {
        upto = min(data.count + Self.window, offer.bytes)
        return .receiving(upto: upto, from: from)
    }

    /// `u32` offset, then bytes of the picture.
    public mutating func receive(_ packet: Data) -> Step {
        guard packet.count > 4, !isWhole else { return .none }
        let offset = packet.prefix(4).reversed().reduce(0) { $0 << 8 | Int($1) }
        guard offset <= data.count else {
            // Everything after the gap keeps coming for a moment, so ask only once.
            return askedAgain ? .none : .report(ask())
        }
        let fresh = packet.dropFirst(4).dropFirst(data.count - offset)
        guard !fresh.isEmpty else { return .none }
        guard data.count + fresh.count <= offer.bytes else { return .report(.failed(.damaged)) }
        data += fresh
        askedAgain = false
        if isWhole {
            let isRight = Data(SHA256.hash(data: data)) == offer.sha256 && data.starts(with: [0xFF, 0xD8])
            return isRight ? .arrived(data) : .report(.failed(.damaged))
        }
        return upto < offer.bytes && upto - data.count <= Self.window / 2 ? .report(welcome(from: nil)) : .none
    }
}
