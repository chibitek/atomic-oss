// The Bluetooth link to Pocket Chibi. iOS keeps a pending connection open for
// the bonded device, wakes the app for its messages while the phone is locked,
// and restores this object if it had to end the app in between.
import CompanionCore
import CoreBluetooth

/// Callbacks arrive on the main queue: 50 small audio frames a second at most.
@MainActor final class PocketChibiCentral: NSObject, PocketChibiLink {
    enum Problem { case off, unauthorized, unsupported, pairingFailed, bondLost, notFound }
    enum Event {
        case link(PocketChibiLinkEvent)
        /// iOS relaunched the app with the device still connected and subscribed.
        case restored
        case found
        case problem(Problem?)
    }

    /// iOS brings each device's connection back under its own name.
    private static func restoreID(_ slot: String) -> String { "com.chibitek.atomic.pocket-chibi" + (slot.isEmpty ? "" : ".\(slot)") }
    private static let service = CBUUID(string: PocketChibi.service)
    private static let controlTX = CBUUID(string: PocketChibi.controlTX)
    private static let controlRX = CBUUID(string: PocketChibi.controlRX)
    private static let uplink = CBUUID(string: PocketChibi.audioUplink)
    private static let downlink = CBUUID(string: PocketChibi.audioDownlink)

    private let onEvent: (Event) -> Void
    private var manager: CBCentralManager!
    /// Paired already, so not the one being added.
    private let isKnown: (UUID) -> Bool
    private var wanted: UUID?
    private var searching = false
    private var searchTimeout: Task<Void, Never>?
    private var peripheral: CBPeripheral?
    private var reassembler = PocketChibiReassembler()
    private var pendingWrites = 0
    private var disconnectWhenWritten = false

    var peripheralID: UUID? { peripheral?.identifier }

    /// Creating the manager asks for Bluetooth permission, so it is made only
    /// for someone who has, or is now pairing, a device.
    init(slot: String, reconnectTo id: UUID?, isKnown: @escaping (UUID) -> Bool, onEvent: @escaping (Event) -> Void) {
        wanted = id
        self.isKnown = isKnown
        self.onEvent = onEvent
        super.init()
        manager = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionRestoreIdentifierKey: Self.restoreID(slot)])
    }

    func search() {
        drop()
        wanted = nil
        searching = true
        onEvent(.problem(nil))
        searchTimeout?.cancel()
        searchTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            guard !Task.isCancelled, let self, self.searching else { return }
            self.stopSearching()
            self.onEvent(.problem(.notFound))
        }
        resume()
    }

    func stopSearching() {
        searching = false
        searchTimeout?.cancel(); searchTimeout = nil
        if manager.state == .poweredOn { manager.stopScan() }
    }

    /// The device answered with its hello: keep reconnecting to it from now on.
    func keep() { wanted = peripheral?.identifier; stopSearching() }

    func retry() { onEvent(.problem(nil)); resume() }

    /// Lets queued messages (`unpair`) go out, then disconnects for good.
    func forget() {
        stopSearching()
        wanted = nil
        guard let peripheral else { return }
        guard peripheral.state == .connected, pendingWrites > 0 else { drop(); return }
        disconnectWhenWritten = true
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if self?.disconnectWhenWritten == true { self?.drop() }
        }
    }

    private func drop() {
        disconnectWhenWritten = false
        guard let old = peripheral else { return }
        peripheral = nil
        if manager.state == .poweredOn { manager.cancelPeripheralConnection(old) }
        onEvent(.link(.down))
    }

    private func resume() {
        guard manager.state == .poweredOn else { return }
        if searching {
            manager.scanForPeripherals(withServices: [Self.service])
        } else if let peripheral, peripheral.identifier == wanted, peripheral.state == .connected {
            peripheral.discoverServices([Self.service])
        } else if let wanted, let known = manager.retrievePeripherals(withIdentifiers: [wanted]).first {
            connect(known)
        }
    }

    /// A connection request to a known device never times out, even while locked.
    private func connect(_ target: CBPeripheral) {
        peripheral = target
        target.delegate = self
        reassembler = PocketChibiReassembler()
        pendingWrites = 0
        manager.connect(target)
    }

    private func characteristic(_ id: CBUUID) -> CBCharacteristic? {
        peripheral?.services?.first { $0.uuid == Self.service }?.characteristics?.first { $0.uuid == id }
    }

    /// Only while adding a device, to see how far it gets.
    private func tracePairing(_ step: String, _ error: Error? = nil) {
        guard searching else { return }
        let code = (error as NSError?).map { " error=\($0.domain) \($0.code)" } ?? ""
        trace("pairing: \(step)\(code)")
    }
    private func fail(_ problem: Problem) {
        // Retrying by itself would only bring the pairing dialog back again and again.
        stopSearching()
        drop()
        onEvent(.problem(problem))
    }
    private static func problem(for error: Error?) -> Problem? {
        guard let error = error as NSError? else { return nil }
        if error.domain == CBErrorDomain, error.code == CBError.peerRemovedPairingInformation.rawValue { return .bondLost }
        let refused: [CBATTError.Code] = [.insufficientAuthentication, .insufficientEncryption, .insufficientAuthorization, .insufficientEncryptionKeySize]
        if error.domain == CBATTErrorDomain, refused.contains(where: { $0.rawValue == error.code }) { return .pairingFailed }
        return nil
    }

    // MARK: - PocketChibiLink

    /// One ATT value: the write-with-response limit would allow slow long writes.
    var audioLimit: Int { min(512, peripheral?.maximumWriteValueLength(for: .withoutResponse) ?? 0) }
    var canSendAudio: Bool { peripheral?.state == .connected && peripheral?.canSendWriteWithoutResponse == true }

    func send(_ message: PocketChibiPhoneMessage) {
        guard let peripheral, peripheral.state == .connected, let target = characteristic(Self.controlRX) else { return }
        for part in message.encoded() {
            for fragment in PocketChibiFraming.fragments(part, limit: audioLimit) {
                pendingWrites += 1
                peripheral.writeValue(fragment, for: target, type: .withResponse)
            }
        }
    }

    /// The answer goes to the trace.
    func readSignal() { if peripheral?.state == .connected { peripheral?.readRSSI() } }

    func sendAudio(_ packet: Data) {
        guard let target = characteristic(Self.downlink) else { return }
        peripheral?.writeValue(packet, for: target, type: .withoutResponse)
    }
}

extension PocketChibiCentral: @preconcurrency CBCentralManagerDelegate {
    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        guard let restored = (dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral])?.first(where: { $0.identifier == wanted }) else { return }
        peripheral = restored
        restored.delegate = self
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            onEvent(.problem(nil))
            // Still subscribed means the device will not say hello again. Nothing can be sent before the radio is on.
            if peripheral?.state == .connected, characteristic(Self.controlTX)?.isNotifying == true, characteristic(Self.uplink)?.isNotifying == true {
                onEvent(.restored)
            } else { resume() }
        case .poweredOff: lost(.off)
        case .unauthorized: lost(.unauthorized)
        case .unsupported: lost(.unsupported)
        default: lost(nil)
        }
    }
    /// Every connection is void once the radio is not on.
    private func lost(_ problem: Problem?) {
        if peripheral != nil { peripheral = nil; onEvent(.link(.down)) }
        onEvent(.problem(problem))
    }

    func centralManager(_ central: CBCentralManager, didDiscover found: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        guard searching, peripheral == nil, !isKnown(found.identifier) else { return }
        central.stopScan()
        // From here the person is typing the code, so the search can no longer time out.
        searchTimeout?.cancel(); searchTimeout = nil
        tracePairing("found")
        onEvent(.found)
        connect(found)
    }

    func centralManager(_ central: CBCentralManager, didConnect connected: CBPeripheral) {
        guard connected === peripheral else { central.cancelPeripheralConnection(connected); return }
        tracePairing("connected")
        connected.discoverServices([Self.service])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect failed: CBPeripheral, error: Error?) {
        // Unlike a pending connection this returns at once, so pause before the next try.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            self?.ended(failed, error)
        }
    }
    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral gone: CBPeripheral, error: Error?) { ended(gone, error) }

    private func ended(_ gone: CBPeripheral, _ error: Error?) {
        guard gone === peripheral else { return }
        tracePairing("disconnected", error)
        if let problem = Self.problem(for: error) { fail(problem); return }
        let pairing = searching
        peripheral = nil
        disconnectWhenWritten = false
        onEvent(.link(.down))
        // While pairing, a dropped link means the code was not entered in time.
        if pairing { fail(.pairingFailed) } else if wanted == gone.identifier { connect(gone) }
    }
}

extension PocketChibiCentral: @preconcurrency CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        tracePairing("services=\(peripheral.services?.count ?? 0)", error)
        guard let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else { return }
        peripheral.discoverCharacteristics(nil, for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        tracePairing("characteristics=\(service.characteristics?.count ?? 0)", error)
        // Audio first: the device says hello when control is subscribed, and by
        // then the whole link must work. The first subscription starts pairing.
        guard let uplink = characteristic(Self.uplink) else { return }
        if uplink.isNotifying { subscribeControl() } else { peripheral.setNotifyValue(true, for: uplink) }
    }

    private func subscribeControl() {
        guard let control = characteristic(Self.controlTX), !control.isNotifying else { return }
        peripheral?.setNotifyValue(true, for: control)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        tracePairing("\(characteristic.uuid == Self.uplink ? "audio" : "control") on=\(characteristic.isNotifying)", error)
        if let error { fail(Self.problem(for: error) ?? .pairingFailed); return }
        if characteristic.uuid == Self.uplink, characteristic.isNotifying { subscribeControl() }
    }

    func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {
        peripheral.discoverServices([Self.service])
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral, error == nil, let value = characteristic.value else { return }
        switch characteristic.uuid {
        case Self.controlTX:
            tracePairing("message bytes=\(value.count)")
            if let whole = reassembler.add(value), let message = PocketChibiDeviceMessage.decode(whole) { onEvent(.link(.message(message))) }
        case Self.uplink:
            onEvent(.link(.uplink(value)))
        default: break
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard peripheral === self.peripheral else { return }
        pendingWrites = max(0, pendingWrites - 1)
        if disconnectWhenWritten, pendingWrites == 0 { drop() }
    }

    func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {
        if error == nil { trace("signal \(RSSI) dBm") }
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) { onEvent(.link(.ready)) }
}
