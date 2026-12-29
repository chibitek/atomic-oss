// The pinned row's order, shared with the desktop's pinned grid. A pin's
// `pinnedAt` stamp is its place (HomeRoster sorts by it); PUT
// /api/pins/order hands the stamps back out in a new order. Chibi always
// leads the row and never moves.
import Foundation

public struct PinRef: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case bot, room }
    public let kind: Kind
    public let id: String

    public init(kind: Kind, id: String) {
        self.kind = kind
        self.id = id
    }
}

/// One pin as the server answers a reorder: where it now sits.
public struct PinStamp: Codable, Equatable, Sendable {
    public let kind: PinRef.Kind
    public let id: String
    public let pinnedAt: Double?
}

struct PinOrderBody: Encodable { let order: [PinRef] }
struct PinOrderResponse: Decodable { let pins: [PinStamp] }

extension CompanionState {
    /// The movable pins (Chibi left out) in the row's current order.
    public var movablePins: [PinRef] { movablePins(in: homeRoster().pinned) }

    /// The same for a pinned row the caller already has.
    public func movablePins(in pinned: [HomeEntry]) -> [PinRef] {
        let chibiId = Self.chibi(in: bots.filter { $0.hidden != true })?.id
        return pinned.compactMap { entry in
            switch entry.chat {
            case let .bot(bot): return bot.id == chibiId ? nil : PinRef(kind: .bot, id: bot.id)
            case let .room(room): return PinRef(kind: .room, id: room.id)
            }
        }
    }

    /// The order after moving `id` one place (`-1` left, `1` right), or nil
    /// when it is Chibi, not pinned, or already at that end.
    public func pinOrder(moving id: String, by direction: Int) -> [PinRef]? {
        var order = movablePins
        guard let index = order.firstIndex(where: { $0.id == id }) else { return nil }
        let destination = index + (direction < 0 ? -1 : 1)
        guard order.indices.contains(destination) else { return nil }
        order.swapAt(index, destination)
        return order
    }

    /// Apply the server's answer so the row moves before the next refresh.
    public mutating func applyPinStamps(_ pins: [PinStamp]) {
        for pin in pins {
            switch pin.kind {
            case .bot:
                if let index = bots.firstIndex(where: { $0.id == pin.id }) { bots[index].pinnedAt = pin.pinnedAt }
            case .room:
                if let index = rooms.firstIndex(where: { $0.id == pin.id }) { rooms[index].pinnedAt = pin.pinnedAt }
            }
        }
    }
}
