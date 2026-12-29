// Every Chibi device this iPhone is paired with. Each has its own bridge, with
// its own connection, settings and conversation; what they share is here.
import CompanionCore
import Foundation
import Observation

@MainActor @Observable
final class PocketChibiDevices {
    static let shared = PocketChibiDevices()
    private static let key = "pocketChibi.devices"

    private(set) var list: PocketChibiDeviceList
    private(set) var paired: [PocketChibiBridge] = []
    /// For the next pairing. Kept until it succeeds.
    @ObservationIgnored private var next: [Bool: PocketChibiBridge] = [:]
    @ObservationIgnored private weak var session: Session?
    @ObservationIgnored private var firstToHear = PocketChibiFirstToHear()

    private init() {
        list = PocketChibiDeviceList(saved: UserDefaults.standard.data(forKey: Self.key), single: UserDefaults.standard.string(forKey: PocketChibiBridge.singleDeviceKey))
        paired = list.devices.map { PocketChibiBridge(slot: $0.slot, isGlasses: $0.model == PocketChibiKnownDevice.glasses, devices: self) }
    }

    var isPaired: Bool { !paired.isEmpty }
    func title(_ bridge: PocketChibiBridge) -> String { list.title(bridge.slot) }

    /// The one to pair with when a device is added.
    func forPairing(glasses: Bool) -> PocketChibiBridge {
        if let next = next[glasses] { return next }
        let new = PocketChibiBridge(slot: UUID().uuidString, isGlasses: glasses, devices: self)
        new.session = session
        next[glasses] = new
        return new
    }

    // MARK: - From the app

    func attach(_ session: Session) {
        self.session = session
        paired.forEach { $0.session = session }
        PhoneTimerCenter.shared.changed = { [weak self] in self?.paired.forEach { $0.sendTimers() } }
        PhoneTimerCenter.shared.pocketChibiRings = { [weak self] in self?.paired.contains { $0.ringsTimersNow } == true }
    }
    /// Called at launch, including the launches iOS makes in the background for Bluetooth.
    func start() { paired.forEach { $0.start() } }
    func setForeground(_ value: Bool) {
        trace(value ? "on screen" : "off screen")
        paired.forEach { $0.setForeground(value) }
        if value { session?.phoneCapabilities.pocketChibiApproval.show() }
    }

    // MARK: - From the bridges

    func didPair(_ bridge: PocketChibiBridge, peripheral: UUID, model: String?) {
        list.paired(.init(slot: bridge.slot, peripheral: peripheral, model: model, name: list.device(bridge.slot)?.name))
        save()
        if !paired.contains(where: { $0 === bridge }) { paired.append(bridge) }
        if next[bridge.isGlasses] === bridge { next[bridge.isGlasses] = nil }
    }
    func setModel(_ model: String?, of bridge: PocketChibiBridge) {
        guard let known = list.device(bridge.slot), known.model != model else { return }
        list.setModel(model, for: bridge.slot)
        save()
    }
    func rename(_ bridge: PocketChibiBridge, to name: String) { list.setName(name, for: bridge.slot); save() }
    func forget(_ bridge: PocketChibiBridge) {
        list.forget(bridge.slot)
        save()
        paired.removeAll { $0 === bridge }
    }
    /// Connections to the servers are shared, so nobody closes them under another's question.
    func othersAreBusy(than bridge: PocketChibiBridge) -> Bool { paired.contains { $0 !== bridge && $0.isBusy } }

    func answers(_ bridge: PocketChibiBridge, began: ContinuousClock.Instant) { firstToHear.answers(bridge.slot, began: began) }
    func isTaken(for bridge: PocketChibiBridge, began: ContinuousClock.Instant) -> Bool { firstToHear.isTaken(for: bridge.slot, began: began) }

    private func save() { UserDefaults.standard.set(list.data, forKey: Self.key) }
}
