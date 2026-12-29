// The Bluetooth link to Chibi on smart glasses. Same as in chibi-glasses, except that each pair has its own name here.
import CompanionCore
import CoreBluetooth
import UIKit

/// Carries bytes to one pair of glasses. Everything runs on the main queue.
@MainActor protocol GlassesRadio: AnyObject {
    var onEvent: (GlassesRadioEvent) -> Void { get set }
    /// The largest message, once connected.
    var pieceSize: Int { get }
    func start()
    func send(_ data: Data)
    /// Bytes not sent yet.
    var backlog: Int { get }
    /// Leaves these glasses. With `skipping`, tries others first.
    func drop(skipping: Bool)
    func stop()
}
enum GlassesRadioEvent { case searching, joined, left, bytes(Data), idle, unavailable(String), step(String) }

/// The Bluetooth LE central. iOS starts the app for it, also with the iPhone locked.
@MainActor final class BluetoothRadio: NSObject, GlassesRadio {
    private static let service = CBUUID(string: "7B1E0010-5C1A-4B0E-9D5E-C41B1A5E5001")
    private static let fromGlasses = CBUUID(string: "7B1E0011-5C1A-4B0E-9D5E-C41B1A5E5001")
    private static let toGlasses = CBUUID(string: "7B1E0012-5C1A-4B0E-9D5E-C41B1A5E5001")

    var onEvent: (GlassesRadioEvent) -> Void = { _ in }
    private var central: CBCentralManager?
    private var glasses: CBPeripheral?
    private var writer: CBCharacteristic?
    private var outbox = Data()
    private var joined = false
    private var attempt = 0
    /// How often this connection was asked for Chibi, and how many copies of it have not answered.
    private var asked = 0
    private var unread = 0
    private var skipped: [UUID: Date] = [:]
    /// Some links stop telling iOS when there is room. Then every piece waits for its confirmation.
    private var confirming = false
    private var awaiting = false
    private var watching = false
    private var written = 0
    private var adopted = Date.distantPast
    /// How long the next search waits. Glasses that lost track of a request refuse everything until the link has really ended.
    private var rest = 0.0
    private var refusals = 0
    private var returning: NSObjectProtocol?
    private let slot: String

    init(slot: String) { self.slot = slot }

    var pieceSize: Int { min(512, max(20, glasses?.maximumWriteValueLength(for: .withoutResponse) ?? 20)) }
    var backlog: Int { outbox.count }

    func start() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionRestoreIdentifierKey: "com.chibitek.atomic.glasses.\(slot)"])
        returning = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.retryStale() }
        }
    }

    func stop() {
        if let returning { NotificationCenter.default.removeObserver(returning) }
        returning = nil
        if let glasses { central?.cancelPeripheralConnection(glasses) }
        central?.stopScan()
        central?.delegate = nil
        central = nil
        forget()
    }

    func send(_ data: Data) { guard joined else { return }; outbox += data; pump() }

    func drop(skipping: Bool) {
        guard let glasses else { return }
        if skipping { skipped[glasses.identifier] = .now }
        central?.cancelPeripheralConnection(glasses)
    }

    private func forget() {
        glasses = nil; writer = nil; outbox = Data()
        awaiting = false; confirming = false
        attempt += 1
        if joined { joined = false; onEvent(.left) }
    }

    /// The glasses change their Bluetooth address, so they are found by their service, never by an old identifier.
    private func search() {
        guard let central, central.state == .poweredOn else { return }
        forget()
        skipped = skipped.filter { $0.value.timeIntervalSinceNow > -60 }
        onEvent(.searching)
        step("searching")
        central.scanForPeripherals(withServices: [Self.service], options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
    }

    private func step(_ text: String) { trace("radio: \(text)"); onEvent(.step(text)) }

    /// A connection begun in the background may be waiting for an address the glasses no longer use.
    private func retryStale() {
        guard let glasses, !joined, adopted.timeIntervalSinceNow < -10 else { return }
        step("no answer, starting over")
        central?.cancelPeripheralConnection(glasses)
        search()
    }

    private func adopt(_ peripheral: CBPeripheral) {
        // The scan goes on until the link works: glasses that restart come back under a new address.
        glasses = peripheral
        adopted = .now
        asked = 0
        peripheral.delegate = self
        step("found, connecting, state \(peripheral.state.rawValue)")
        attempt += 1
        if peripheral.state == .connected { peripheral.discoverServices([Self.service]) } else { central?.connect(peripheral) }
        // iOS never gives up on a connection by itself. With the app on screen, try again. Locked, waiting is what brings the link back.
        let mine = attempt
        DispatchQueue.main.asyncAfter(deadline: .now() + 10.1) { [weak self] in
            guard let self, self.attempt == mine, UIApplication.shared.applicationState == .active else { return }
            self.retryStale()
        }
    }

    private func pump() {
        guard let glasses, let writer, joined, !awaiting else { return }
        func next() -> Data {
            let piece = Data(outbox.prefix(pieceSize))
            outbox = Data(outbox.dropFirst(piece.count))
            written += 1
            return piece
        }
        if confirming {
            guard !outbox.isEmpty else { return }
            awaiting = true
            glasses.writeValue(next(), for: writer, type: .withResponse)
            giveUpWithoutAnswer()
            return
        }
        while !outbox.isEmpty, glasses.canSendWriteWithoutResponse { glasses.writeValue(next(), for: writer, type: .withoutResponse) }
        if !outbox.isEmpty { watchForStall() }
    }

    /// Ends the link and stays away for 5 seconds, then longer each time.
    private func leaveAlone(_ peripheral: CBPeripheral) {
        refusals += 1
        rest = min(30, 5 * Double(refusals))
        central?.cancelPeripheralConnection(peripheral)
    }
    private func searchAfterRest() {
        guard rest > 0 else { search(); return }
        let pause = rest
        rest = 0
        forget()
        central?.stopScan()
        step("pausing \(Int(pause)) s")
        onEvent(.searching)
        let mine = attempt
        DispatchQueue.main.asyncAfter(deadline: .now() + pause) { [weak self] in
            guard let self, self.attempt == mine else { return }
            self.search()
        }
    }

    /// iOS waits 30 seconds for a confirmation, and nothing else gets through meanwhile. A new link takes about one.
    private func giveUpWithoutAnswer() {
        let mine = attempt, piece = written
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
            guard let self, self.attempt == mine, self.awaiting, self.written == piece, let glasses = self.glasses else { return }
            self.step("the glasses stopped answering, connecting again")
            self.leaveAlone(glasses)
        }
    }

    private func watchForStall() {
        guard !watching else { return }
        watching = true
        let before = written, mine = attempt
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self else { return }
            self.watching = false
            guard self.attempt == mine else { return }
            if self.written == before, !self.outbox.isEmpty, !self.confirming {
                trace("sending stalled, now confirming each piece")
                self.confirming = true
            }
            self.pump()
        }
    }
}

extension BluetoothRadio: @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
    func centralManager(_ central: CBCentralManager, willRestoreState state: [String: Any]) {
        glasses = (state[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral])?.first
        glasses?.delegate = self
        trace("started by iOS for Bluetooth")
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            // A link from before this launch has keys nobody remembers, so begin again.
            if let glasses, glasses.state == .connected { central.cancelPeripheralConnection(glasses) }
            else if let glasses, glasses.state == .connecting { adopt(glasses) }
            else { search() }
        case .unauthorized: forget(); onEvent(.unavailable(String(localized: "Atomic isn't allowed to use Bluetooth. Turn it on in iOS Settings, Apps, Atomic.")))
        case .poweredOff: forget(); onEvent(.unavailable(String(localized: "Bluetooth is off. Turn it on in Control Center.")))
        // iOS also says this for a moment while Bluetooth starts again, for example after Try to connect.
        case .unsupported:
            step("Bluetooth not ready")
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak central] in
                guard let self, let central, self.central === central, central.state == .unsupported else { return }
                self.onEvent(.unavailable(String(localized: "Bluetooth didn't start. Turn it off and on in iOS Settings, then try again.")))
            }
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        guard !joined, skipped[peripheral.identifier].map({ $0.timeIntervalSinceNow < -30 }) ?? true else { return }
        if let old = glasses {
            // In the background iOS reports each address once, so this may be the only chance.
            guard old.identifier != peripheral.identifier, old.state != .connected,
                  adopted.timeIntervalSinceNow < -5 || UIApplication.shared.applicationState == .background else { return }
            step("new address")
            glasses = nil
            central.cancelPeripheralConnection(old)
        }
        adopt(peripheral)
    }
    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard glasses === peripheral else { return }
        step("connected")
        peripheral.discoverServices([Self.service])
    }
    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) { if glasses === peripheral { step("could not connect, code \((error as NSError?)?.code ?? 0)"); search() } }
    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard glasses === peripheral else { return }
        step("disconnected, code \((error as NSError?)?.code ?? 0)")
        searchAfterRest()
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard glasses === peripheral, !joined else { return }
        let ours = peripheral.services?.filter { $0.uuid == Self.service } ?? []
        unread = ours.count
        guard !ours.isEmpty else { askAgain("Chibi was not found, \(peripheral.services?.count ?? 0) services", error); return }
        // After Chibi on the glasses restarts, an empty old copy can stand beside the real one.
        ours.forEach { peripheral.discoverCharacteristics(nil, for: $0) }
    }

    /// iOS can remember the glasses from before Chibi restarted there. It only finds that out while the link stays up.
    private func askAgain(_ why: String, _ error: Error?) {
        step("\(why), code \((error as NSError?)?.code ?? 0), try \(asked + 1)")
        guard let glasses else { return }
        guard asked < 5 else { central?.cancelPeripheralConnection(glasses); return }
        asked += 1
        let mine = attempt
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self, self.attempt == mine, !self.joined, let glasses = self.glasses, glasses.state == .connected else { return }
            glasses.discoverServices(self.asked % 2 == 1 ? nil : [Self.service])
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard glasses === peripheral, !joined, service.uuid == Self.service else { return }
        unread -= 1
        guard let reader = service.characteristics?.first(where: { $0.uuid == Self.fromGlasses }),
              let writer = service.characteristics?.first(where: { $0.uuid == Self.toGlasses }) else {
            if unread == 0 { askAgain("Chibi did not answer fully, \(peripheral.services?.filter { $0.uuid == Self.service }.count ?? 0) copies, parts \(service.characteristics?.count ?? 0)", error) }
            return
        }
        self.writer = writer
        central?.stopScan()
        step("talking to Chibi on the glasses")
        // Their first message can come before iOS reports that this worked.
        joined = true
        onEvent(.joined)
        // The glasses begin when they see this change, so make sure that it is one.
        if reader.isNotifying { peripheral.setNotifyValue(false, for: reader) }
        peripheral.setNotifyValue(true, for: reader)
    }
    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard glasses === peripheral else { return }
        if let error { step("the glasses refused, code \((error as NSError).code)"); leaveAlone(peripheral) }
        else if characteristic.isNotifying { refusals = 0 }
    }
    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        if glasses === peripheral, joined, let value = characteristic.value { onEvent(.bytes(value)) }
    }
    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        awaiting = false
        // Losing one piece makes the rest unreadable.
        if let error { step("the glasses refused a message, code \((error as NSError).code)"); central?.cancelPeripheralConnection(peripheral); return }
        pump()
        onEvent(.idle)
    }
    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) { pump(); onEvent(.idle) }
    func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidated: [CBService]) {
        guard glasses === peripheral, invalidated.contains(where: { $0.uuid == Self.service }) else { return }
        step("Chibi on the glasses restarted")
        if joined { central?.cancelPeripheralConnection(peripheral) } else { peripheral.discoverServices([Self.service]) }
    }
}

#if targetEnvironment(simulator)
import Network

/// The iPhone simulator has no Bluetooth. It talks to the glasses app on the Android emulator, so both can be tested on one Mac.
@MainActor final class SocketRadio: GlassesRadio {
    var onEvent: (GlassesRadioEvent) -> Void = { _ in }
    private var connection: NWConnection?
    private(set) var backlog = 0
    private var stopped = false
    let pieceSize = 512

    func start() { stopped = false; onEvent(.searching); open() }
    func stop() { stopped = true; connection?.cancel() }
    func drop(skipping: Bool) { connection?.cancel() }

    private func open() {
        let new = NWConnection(host: "127.0.0.1", port: 47310, using: .tcp)
        connection = new
        new.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                guard let self, self.connection === new else { return }
                switch state {
                case .ready: self.backlog = 0; self.onEvent(.joined); self.read(new)
                case .failed, .cancelled, .waiting: self.connection = nil; new.cancel(); self.onEvent(.left); self.again()
                default: break
                }
            }
        }
        new.start(queue: .main)
    }
    private func again() {
        guard !stopped else { return }
        onEvent(.searching)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in if self?.stopped == false, self?.connection == nil { self?.open() } }
    }
    private func read(_ from: NWConnection) {
        from.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, done, error in
            MainActor.assumeIsolated {
                guard let self, self.connection === from else { return }
                if let data { self.onEvent(.bytes(data)) }
                if done || error != nil { from.cancel() } else { self.read(from) }
            }
        }
    }
    func send(_ data: Data) {
        guard let connection else { return }
        backlog += data.count
        connection.send(content: data, completion: .contentProcessed { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.connection === connection else { return }
                self.backlog -= data.count
                self.onEvent(.idle)
            }
        })
    }
}
#endif
