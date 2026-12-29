// The paired Chibi devices. Each has a slot that names its own settings, Wi-Fi
// key and Bluetooth connection, so one can be added or forgotten without the others.
import Foundation

public struct PocketChibiKnownDevice: Codable, Equatable, Sendable, Identifiable {
    public var id: String { slot }
    /// Empty for the device paired before Atomic knew more than one.
    public let slot: String
    /// How iOS names it on this iPhone.
    public var peripheral: UUID
    /// What the device says it is. nil for the Waveshare one, which says nothing.
    public var model: String?
    /// The person's own name for it.
    public var name: String?
    public init(slot: String, peripheral: UUID, model: String? = nil, name: String? = nil) {
        self.slot = slot; self.peripheral = peripheral; self.model = model; self.name = name
    }

    /// Smart glasses with Chibi on them.
    public static let glasses = "rokid"
    /// The software that comes with Atomic is made for one kind of device only.
    public static func takesBundledUpdate(model: String?) -> Bool { model == nil }
    public static func kind(model: String?) -> String {
        switch model {
        case nil: "Pocket Chibi"
        case "bk7259": "Beken kit"
        case glasses: "Glasses"
        default: "Chibi device"
        }
    }
}

public struct PocketChibiDeviceList: Equatable, Sendable {
    public private(set) var devices: [PocketChibiKnownDevice]

    /// `single` is the one device an older Atomic had paired. It counts only until a list exists.
    public init(saved: Data?, single: String?) {
        if let saved {
            devices = (try? JSONDecoder().decode([PocketChibiKnownDevice].self, from: saved)) ?? []
        } else {
            devices = single.flatMap(UUID.init(uuidString:)).map { [PocketChibiKnownDevice(slot: "", peripheral: $0)] } ?? []
        }
    }
    public var data: Data? { try? JSONEncoder().encode(devices) }

    public func device(_ slot: String) -> PocketChibiKnownDevice? { devices.first { $0.slot == slot } }
    public func knows(_ peripheral: UUID) -> Bool { devices.contains { $0.peripheral == peripheral } }

    /// A pairing completed. It replaces what the slot had, and keeps the order.
    public mutating func paired(_ device: PocketChibiKnownDevice) {
        if let index = devices.firstIndex(where: { $0.slot == device.slot }) { devices[index] = device } else { devices.append(device) }
    }
    public mutating func setModel(_ model: String?, for slot: String) { change(slot) { $0.model = model } }
    public mutating func setName(_ name: String, for slot: String) {
        let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(30))
        change(slot) { $0.name = name.isEmpty ? nil : name }
    }
    public mutating func forget(_ slot: String) { devices.removeAll { $0.slot == slot } }

    private mutating func change(_ slot: String, _ body: (inout PocketChibiKnownDevice) -> Void) {
        if let index = devices.firstIndex(where: { $0.slot == slot }) { body(&devices[index]) }
    }

    /// What to call each device. Two of a kind are told apart by a number.
    public func title(_ slot: String) -> String {
        guard let device = device(slot) else { return PocketChibiKnownDevice.kind(model: nil) }
        if let name = device.name { return name }
        let kind = PocketChibiKnownDevice.kind(model: device.model)
        let same = devices.filter { $0.name == nil && $0.model == device.model }
        guard same.count > 1, let index = same.firstIndex(of: device), index > 0 else { return kind }
        return "\(kind) \(index + 1)"
    }
}

/// Several devices in one room hear the same words. The first to understand them answers.
public struct PocketChibiFirstToHear: Sendable {
    private var last: (slot: String, began: ContinuousClock.Instant)?
    public init() {}
    public mutating func answers(_ slot: String, began: ContinuousClock.Instant) { last = (slot, began) }
    /// Whether another device already answers speech that began at about the same time.
    public func isTaken(for slot: String, began: ContinuousClock.Instant) -> Bool {
        guard let last, last.slot != slot else { return false }
        let apart = began - last.began
        return apart > .seconds(-3) && apart < .seconds(3)
    }
}
