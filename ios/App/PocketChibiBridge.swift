// Pocket Chibi, end to end: tap the device's screen, speak, and hear Chibi.
//
// The device is a microphone, a speaker and a screen. Everything it needs is
// done here with the sign-in and keys this iPhone already has, and none of
// them ever go to the device. Turns do not depend on what is on screen.
import CompanionCore
import Observation
import os
import UIKit

/// Numbers only. Never audio, text, names or keys.
private let log = Logger(subsystem: "com.chibitek.atomic.companion", category: "pocket-chibi")

private struct KeychainPocketChibiIdentity: PocketChibiIdentityStore {
    let account: String
    init(slot: String) { account = "pocket-chibi-link" + (slot.isEmpty ? "" : ".\(slot)") }
    func load() throws -> PocketChibiLinkIdentity? {
        try Keychain.token(for: account).flatMap { try? JSONDecoder().decode(PocketChibiLinkIdentity.self, from: Data($0.utf8)) }
    }
    func save(_ identity: PocketChibiLinkIdentity) throws {
        try Keychain.save(String(decoding: try JSONEncoder().encode(identity), as: UTF8.self), for: account)
    }
    func remove() -> Bool { Keychain.remove(account) }
}

/// Numbers and stage names of recent turns. Development builds also keep them in a file, because a
/// turn that fails while Atomic is in the background happens with nothing attached to see it.
@MainActor func trace(_ line: String) {
    log.info("\(line, privacy: .public)")
    #if DEBUG
    let app = UIApplication.shared.applicationState
    let entry = "\(Date.now.ISO8601Format()) \(app == .active ? "active" : app == .inactive ? "inactive" : "background") \(line)"
    let file = URL.libraryDirectory.appending(path: "pocket-chibi-trace.txt")
    let kept = ((try? String(contentsOf: file, encoding: .utf8)) ?? "").split(separator: "\n").suffix(500).map(String.init)
    try? (kept + [entry]).joined(separator: "\n").write(to: file, atomically: true, encoding: .utf8)
    #endif
}

/// One device. `PocketChibiDevices` has all of them.
@MainActor @Observable
final class PocketChibiBridge: Identifiable {
    /// Where an Atomic that knew only one device kept it.
    static let singleDeviceKey = "pocketChibi.peripheral"
    /// Names what belongs to this device: preferences, Wi-Fi key and connection. Empty for the first one.
    let slot: String
    @ObservationIgnored private unowned let devices: PocketChibiDevices

    /// Chibi on smart glasses. They have their own radio, sound format and way to pair.
    let isGlasses: Bool

    init(slot: String, isGlasses: Bool, devices: PocketChibiDevices) {
        self.slot = slot
        self.isGlasses = isGlasses
        self.devices = devices
        let suffix = slot.isEmpty ? "" : ".\(slot)"
        hasNetworksKey = "pocketChibi.hasNetworks" + suffix
        anyTalkKey = "pocketChibi.anyTalkInterrupts" + suffix
        identities = PocketChibiIdentityKeeper(store: KeychainPocketChibiIdentity(slot: slot))
        anyTalkInterrupts = UserDefaults.standard.bool(forKey: anyTalkKey)
    }
    /// Marks this device's lines in the trace.
    private var tag: String { slot.isEmpty ? "" : "\(slot.prefix(4)) " }

    enum Connection: Equatable { case notPaired, searching, enterCode, compareCode(String), confirming, waiting, bluetooth, wifi }

    var isPaired: Bool { devices.list.device(slot) != nil }
    private var model: String? { devices.list.device(slot)?.model }
    private(set) var isPairing = false
    private(set) var deviceFound = false
    /// What the glasses show while pairing.
    private var code: String?
    private var confirmed = false
    private(set) var battery: Int?
    private(set) var charging = false
    private(set) var firmware = ""
    /// Who can speak for Chibi, as offered on the device.
    private(set) var voices: [PocketChibiVoice] = []
    /// The device's own values. nil until it reports them, or when its software is too old to.
    private(set) var settings: PocketChibiSettings?
    @ObservationIgnored private var settingsReports = 0
    /// Why there is no link, or what the last turn ran into.
    private(set) var problem: String?
    private(set) var updateNeeded = false
    /// Chibitek chat was not available for the last answer, so this iPhone gave it.
    private(set) var answeredOnDevice = false
    private(set) var networks: [PocketChibiNetwork] = []
    private(set) var savedNetworks: [String]?
    private(set) var networkError: String?
    private(set) var isScanning = false
    enum UpdateStep: Equatable { case sending(Double), restarting, installed, failed(String) }
    private(set) var updateStep: UpdateStep?
    @ObservationIgnored private var transfer: PocketChibiUpdateTransfer?
    /// The picture the device is sending, and the last one kept, in case the device did not hear that it was.
    @ObservationIgnored private var photo: PocketChibiPhotoTransfer?
    @ObservationIgnored private var photoHeardAt = ContinuousClock.now
    @ObservationIgnored private var photoWatch: Task<Void, Never>?
    @ObservationIgnored private var savedPhoto: PocketChibiPhotoOffer?
    @ObservationIgnored private var updateHeardAt = ContinuousClock.now
    @ObservationIgnored private var updateWatch: Task<Void, Never>?
    /// The device software that came with this version of Atomic.
    @ObservationIgnored private lazy var bundledUpdate = Self.loadUpdate()
    private var links = PocketChibiLinkPreference()

    var connection: Connection {
        switch links.active {
        case .bluetooth: .bluetooth
        case .lan: .wifi
        case nil: isPairing ? pairingStep : isPaired ? .waiting : .notPaired
        }
    }

    private var pairingStep: Connection {
        if let code { return confirmed ? .confirming : .compareCode(code) }
        return deviceFound ? .enterCode : .searching
    }

    /// Whether the device has any network, so the local listener (and its
    /// permission prompt) exists only for someone who set Wi-Fi up.
    @ObservationIgnored private let hasNetworksKey: String
    @ObservationIgnored private let anyTalkKey: String

    @ObservationIgnored weak var session: Session?
    @ObservationIgnored private var central: PocketChibiRadio?
    @ObservationIgnored private var listener: PocketChibiListener?
    @ObservationIgnored private let identities: PocketChibiIdentityKeeper
    @ObservationIgnored private var foreground = false
    @ObservationIgnored private var greeted: Set<PocketChibiLinkKind> = []
    @ObservationIgnored private var machine = PocketChibiTurn()
    /// The current turn, and speech that may yet become one.
    @ObservationIgnored private var works: [UInt16: Work] = [:]
    /// How ignored speech began, for the person to read in Settings. Only in memory, never logged.
    private(set) var ignored: String?
    /// When speech is for Chibi without "Hey Chibi".
    @ObservationIgnored private var invitation = PocketChibiInvitation()
    private func isInvited(_ turn: UInt16) -> Bool { works[turn].map { invitation.covers(began: $0.began, now: .now) } ?? false }
    /// iOS may have suspended Atomic since the last turn, which closes every kept connection.
    @ObservationIgnored private var mayHaveSlept = true
    @ObservationIgnored private var turnEnded = ContinuousClock.now
    @ObservationIgnored private var pauseWatch: Task<Void, Never>?
    @ObservationIgnored private var hold = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored private var scanTimeout: Task<Void, Never>?
    @ObservationIgnored private var clockChanges: [NSObjectProtocol] = []

    private var link: PocketChibiLink? {
        switch links.active {
        case .bluetooth: central
        case .lan: listener
        case nil: nil
        }
    }

    // MARK: - Lifecycle

    var isBusy: Bool { !works.isEmpty }
    var ringsTimersNow: Bool { link != nil && ringsTimers }
    /// Older device software ignores timers.
    private var ringsTimers: Bool { !isGlasses && PocketChibiUpdateFile.is(firmware, atLeast: "0.2.10") }
    /// Older device software does not expect words before the end of a question. Asked when there are words:
    /// after iOS relaunches Atomic, a question can begin before the device has said its version.
    private var showsWords: Bool { isGlasses || PocketChibiUpdateFile.is(firmware, atLeast: "0.2.4") }
    func sendTimers() { link?.send(.timers(PhoneTimerCenter.shared.countdowns, now: .now)) }

    /// The device counts minutes from here, so it needs to hear about every jump.
    private func followClock() {
        guard clockChanges.isEmpty else { return }
        clockChanges = [Notification.Name.NSSystemClockDidChange, .NSSystemTimeZoneDidChange, UIApplication.significantTimeChangeNotification].map {
            NotificationCenter.default.addObserver(forName: $0, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.sendClock() }
            }
        }
    }
    private func sendClock() { link?.send(.clock(minute: PocketChibiTime.minute())) }

    /// The account's voices, as many as the device lists.
    private func sendVoices() async {
        guard let key = WalkieVoiceKey.read() else { return }
        if voices.isEmpty, let all = try? await ElevenLabs.voices(key: key) {
            voices = Array(all.compactMap { PocketChibiVoice(id: $0.id, name: $0.name) }.prefix(PocketChibiVoice.maximum))
        }
        if !voices.isEmpty { link?.send(.voices(voices)) }
    }

    func start() {
        guard central == nil, let known = devices.list.device(slot) else { return }
        central = makeCentral(known.peripheral)
    }

    func setForeground(_ value: Bool) {
        foreground = value
        if !value { mayHaveSlept = true }
        updateListener()
    }

    func pair() {
        guard !isPairing, !isPaired else { return }
        isPairing = true; deviceFound = false; code = nil; problem = nil
        let central = central ?? makeCentral(nil)
        self.central = central
        central.search()
    }

    func cancelPairing() {
        guard isPairing else { return }
        isPairing = false
        central?.forget()
    }

    func reconnect() { problem = nil; central?.retry() }

    func forget() {
        if links.bluetooth { central?.send(.unpair) }
        devices.forget(self)
        UserDefaults.standard.removeObject(forKey: hasNetworksKey)
        if slot.isEmpty { UserDefaults.standard.removeObject(forKey: Self.singleDeviceKey) }
        isPairing = false; problem = nil; updateNeeded = false
        if isUpdating { endUpdate(nil) }
        updateStep = nil
        battery = nil; firmware = ""; settings = nil; networks = []; savedNetworks = nil; networkError = nil; voices = []
        central?.forget()
        updateListener()
        if !identities.endPairing() { problem = String(localized: "Couldn't remove the Wi-Fi link key from this iPhone. Unlock it and try again.") }
    }

    /// The person compared the digits on the lens and here.
    func codesMatch() { confirmed = true; (central as? GlassesCentral)?.codesMatch() }
    func codesDiffer() { (central as? GlassesCentral)?.codesDiffer() }
    var camera: GlassesCamera? { (central as? GlassesCentral)?.camera }

    private func makeCentral(_ id: UUID?) -> PocketChibiRadio {
        if isGlasses { return GlassesCentral(slot: slot, isPaired: id != nil) { [weak self] event in self?.receive(event) } }
        return PocketChibiCentral(slot: slot, reconnectTo: id, isKnown: { [weak self] in self?.devices.list.knows($0) == true }) { [weak self] event in self?.receive(event) }
    }

    // MARK: - Settings on the device

    var canChangeSettings: Bool { settings != nil && link != nil && !updateNeeded }

    func change(_ change: PocketChibiSettingsChange) {
        guard canChangeSettings else { return }
        link?.send(.set(change))
    }

    /// For Chibi: makes the change and says what the device reports back, not what was asked for.
    private var settingsTool: PhoneLocalTool? {
        guard canChangeSettings else { return nil }
        return PhoneLocalTool(tool: PocketChibiSettingsTool.tool) { [weak self] arguments in
            guard let self, self.canChangeSettings else { return "Pocket Chibi is not connected. Nothing changed." }
            guard let change = PocketChibiSettingsTool.change(from: arguments, voices: self.voices) else { return "Those are not settings of Pocket Chibi. Nothing changed." }
            let before = self.settingsReports
            self.change(change)
            for _ in 0..<40 where self.settingsReports == before { try? await Task.sleep(for: .milliseconds(50)) }
            guard self.settingsReports != before, let now = self.settings else { return "Pocket Chibi did not confirm the change." }
            return "Done. Pocket Chibi now: \(now.summary)."
        }
    }

    private var deviceSummary: String? {
        guard canChangeSettings, let settings else { return nil }
        let power = battery.map { ", battery \($0)%\(charging ? " and charging" : "")" } ?? ""
        let names = voices.isEmpty ? "" : ". Voice names: \(voices.map(\.name).joined(separator: "; "))"
        return settings.summary + power + ", connected by \(links.active == .lan ? "Wi-Fi" : "Bluetooth")" + names
    }

    // MARK: - Wi-Fi networks (over Bluetooth only)

    var canManageNetworks: Bool { !isGlasses && links.bluetooth && !updateNeeded }

    func scanNetworks() {
        guard canManageNetworks else { return }
        isScanning = true; networks = []
        central?.send(.wifiScan)
        scanTimeout?.cancel()
        scanTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            if !Task.isCancelled { self?.isScanning = false }
        }
    }
    /// The password goes to the device once and is not kept here.
    func addNetwork(_ ssid: String, password: String) {
        guard canManageNetworks else { return }
        networkError = nil
        central?.send(.wifiAdd(ssid: ssid, password: password))
    }
    func removeNetwork(_ ssid: String) {
        guard canManageNetworks else { return }
        networkError = nil
        central?.send(.wifiRemove(ssid: ssid))
    }

    /// The local link exists only while Atomic is open and Bluetooth is not connected.
    private func updateListener() {
        let wanted = isPaired && foreground && !links.bluetooth && UserDefaults.standard.bool(forKey: hasNetworksKey)
        guard wanted else {
            let old = listener
            old?.stop()
            listener = nil
            return
        }
        guard listener == nil, let identity = try? identities.existing() else { return }
        let new = PocketChibiListener(identity: identity) { [weak self] event in self?.receive(event, over: .lan) }
        do { try new.start(); listener = new } catch { problem = String(localized: "Couldn't start the Wi-Fi link. Bluetooth still works.") }
    }

    // MARK: - Software updates

    private static func loadUpdate(_ url: URL? = Bundle.main.url(forResource: "PocketChibi", withExtension: "update")) -> PocketChibiUpdateFile? {
        url.flatMap { try? Data(contentsOf: $0) }.flatMap(PocketChibiUpdateFile.init)
    }

    #if DEBUG
    /// Bench test: installs a file put here over USB, once, at the next connection.
    private func installTrial() {
        let url = URL.libraryDirectory.appending(path: "pocket-chibi-trial.update")
        guard !isUpdating, PocketChibiKnownDevice.takesBundledUpdate(model: model), let trial = Self.loadUpdate(url) else { return }
        try? FileManager.default.removeItem(at: url)
        bundledUpdate = trial
        installUpdate()
    }
    #endif

    var isUpdating: Bool {
        switch updateStep {
        case .sending, .restarting: true
        default: false
        }
    }
    /// Kept on this iPhone, which decides what counts as an interruption.
    var anyTalkInterrupts: Bool {
        didSet { UserDefaults.standard.set(anyTalkInterrupts, forKey: anyTalkKey); machine.anyTalkInterrupts = anyTalkInterrupts }
    }
    /// The newer version that can be installed now.
    var availableUpdate: String? {
        guard link != nil, !isUpdating, PocketChibiKnownDevice.takesBundledUpdate(model: model), let bundledUpdate, bundledUpdate.isUpdate(for: firmware) else { return nil }
        return bundledUpdate.version
    }

    func installUpdate() {
        guard availableUpdate != nil, let bundledUpdate else { return }
        let transfer = PocketChibiUpdateTransfer(bundledUpdate)
        self.transfer = transfer
        updateStep = .sending(0)
        updateHeardAt = .now
        trace("update \(bundledUpdate.version) began")
        beginHold()
        link?.send(transfer.start)
        updateWatch = Task { [weak self] in
            while !Task.isCancelled, let self, self.isUpdating {
                // The new version has five minutes to reach this iPhone before the device goes back by itself.
                let patience: Duration = self.updateStep == .restarting ? .seconds(420) : .seconds(90)
                if .now - self.updateHeardAt > patience { self.endUpdate(.failed(String(localized: "Pocket Chibi stopped answering. Bring it closer and try again."))) }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    func cancelUpdate() {
        guard case .sending = updateStep else { return }
        link?.send(.updateCancel)
        endUpdate(nil)
    }

    private func endUpdate(_ step: UpdateStep?) {
        trace("update ended \(step.map { "\($0)" } ?? "cancelled")")
        transfer = nil
        updateStep = step
        updateWatch?.cancel(); updateWatch = nil
        endHold()
    }

    private func heard(_ report: PocketChibiUpdateReport) {
        guard transfer != nil else { return }
        updateHeardAt = .now
        switch report {
        case let .receiving(upto, from):
            if let from { trace("update again from \(from)") }
            transfer?.receiving(upto: upto, from: from)
            pump()
        case .restarting:
            trace("update sent")
            updateStep = .restarting
        case let .failed(reason): endUpdate(.failed(Self.updateProblem(reason)))
        }
    }

    private static func updateProblem(_ reason: String) -> String {
        switch reason {
        case "battery": String(localized: "Charge Pocket Chibi to at least 30 percent, or plug it in, then try again.")
        case "busy": String(localized: "Finish talking to Chibi, then try again.")
        case "signature": String(localized: "Pocket Chibi refused this update because Chibitek did not sign it. Nothing changed.")
        case "damaged": String(localized: "The update arrived damaged, so Pocket Chibi did not install it. Try again.")
        case "timeout": String(localized: "Pocket Chibi stopped answering. Bring it closer and try again.")
        default: String(localized: "Pocket Chibi couldn't install the update. It still has the version that worked.")
        }
    }

    /// The device is back after installing, with the new version or the one before it.
    private func finishUpdate(_ firmware: String) {
        guard updateStep == .restarting, let transfer else { return }
        endUpdate(firmware == transfer.file.version ? .installed
            : .failed(String(localized: "The new version didn't work, so Pocket Chibi went back to the one before it.")))
    }

    // MARK: - Links

    private func receive(_ event: PocketChibiCentral.Event) {
        switch event {
        case let .link(event): receive(event, over: .bluetooth)
        case .restored:
            setLink(.bluetooth, up: true)
            // The device answers with its own hello, and the usual greeting brings back its settings.
            central?.send(.hello)
        case .found: deviceFound = true
        case let .problem(reason):
            problem = reason.map(Self.text)
            if let reason, reason != .off { isPairing = false }
        }
    }

    private func receive(_ event: GlassesCentral.Event) {
        switch event {
        case let .link(event): receive(event, over: .bluetooth)
        case let .code(digits): code = digits; confirmed = false
        case let .problem(text, ended):
            problem = text
            if ended { isPairing = false; code = nil }
        }
    }

    private static func text(_ problem: PocketChibiCentral.Problem) -> String {
        switch problem {
        case .off: String(localized: "Bluetooth is off. Turn it on in Control Center.")
        case .unauthorized: String(localized: "Atomic isn't allowed to use Bluetooth. Turn it on in iOS Settings, Apps, Atomic.")
        case .unsupported: String(localized: "This device doesn't support Bluetooth LE.")
        case .pairingFailed: String(localized: "Pairing didn't finish. Try again and type the six digits shown on Pocket Chibi.")
        case .bondLost: String(localized: "Pocket Chibi no longer knows this iPhone. Forget it here and in iOS Settings, Bluetooth, then pair again.")
        case .notFound: String(localized: "No Pocket Chibi found. Hold its button for 8 seconds until it shows pairing, then try again.")
        }
    }

    private func setLink(_ kind: PocketChibiLinkKind, up: Bool) {
        if !up { greeted.remove(kind) }
        guard links.set(kind, up: up) else { return }
        trace("\(tag)link \(kind.rawValue) \(up ? "up" : "down")")
        if links.active == nil { settings = nil }
        // The device throws the picture away too.
        endPhoto(nil)
        savedPhoto = nil
        run(machine.handle(.linkLost))
        if kind == .bluetooth {
            if !up { isScanning = false; networks = [] }
            updateListener()
        }
    }

    private func receive(_ event: PocketChibiLinkEvent, over kind: PocketChibiLinkKind) {
        if case .down = event { setLink(kind, up: false); return }
        if case let .message(.hello(version, firmware, model)) = event { greet(version, firmware, model, over: kind); return }
        // Bluetooth always wins, so the other link has nothing to say meanwhile.
        guard kind == links.active, !updateNeeded else { return }
        switch event {
        case let .message(message):
            guard message.allowed(over: kind) else { return }
            note(message)
            run(machine.handle(.device(message)))
        case let .uplink(data):
            if photo != nil { receive(picture: data) }
            else if let packet = PocketChibiAudioPacket(data) { run(machine.handle(.audio(packet))) }
        case .ready: pump()
        case .down: break
        }
    }

    private func greet(_ version: Int, _ firmware: String, _ model: String?, over kind: PocketChibiLinkKind) {
        let link: PocketChibiLink? = kind == .bluetooth ? central : listener
        // The device repeats hello until it hears ours, so answer every one
        // and do the rest once per connection.
        link?.send(.hello)
        guard greeted.insert(kind).inserted else { return }
        self.firmware = firmware
        trace("\(tag)device software \(firmware) \(model ?? "")")
        devices.setModel(model, of: self)
        finishUpdate(firmware)
        updateNeeded = version != PocketChibi.version
        if kind == .bluetooth {
            var identity: PocketChibiLinkIdentity?
            if isPairing, let id = central?.peripheralID {
                if !isGlasses { identity = try? identities.beginPairing() }
                devices.didPair(self, peripheral: id, model: model)
                UserDefaults.standard.set(false, forKey: hasNetworksKey)
                central?.keep()
                isPairing = false; code = nil; problem = nil
            } else if !isGlasses { identity = try? identities.current() }
            if let identity, !updateNeeded { link?.send(.lan(identity)) }
        }
        setLink(kind, up: true)
        guard !updateNeeded else { return }
        followClock()
        sendClock()
        sendTimers()
        Task { await sendVoices() }
        // Ready before the first question.
        session?.phoneCapabilities.load()
        Task {
            _ = await StikiAccount.shared.hostedToken(refresh: false)
            session?.phoneCapabilities.prepareForPocketChibi()
        }
        #if DEBUG
        installTrial()
        #endif
    }

    private func note(_ message: PocketChibiDeviceMessage) {
        switch message {
        case let .settings(settings): self.settings = settings; settingsReports += 1
        case let .status(battery, charging):
            self.battery = battery; self.charging = charging
            trace("battery \(battery)% charging \(charging)")
        case let .wifiFound(found): networks = found; isScanning = false; scanTimeout?.cancel()
        case let .wifiSaved(ssids, error):
            savedNetworks = ssids; networkError = error
            UserDefaults.standard.set(!ssids.isEmpty, forKey: hasNetworksKey)
        case let .update(report): heard(report)
        case let .timerStop(id): PhoneTimerCenter.shared.stop(key: id)
        case let .photo(offer): offered(offer)
        case let .photoCancel(id): if photo?.offer.id == id { trace("picture cancelled"); endPhoto(nil) }
        case .pttDown: endPhoto(nil)
        case let .played(turn) where turn == machine.turn: invitation.answered(at: .now)
        case let .metric(_, milliseconds): trace("device firstAudio ms=\(milliseconds)")
        default: break
        }
    }

    // MARK: - Pictures

    private func offered(_ offer: PocketChibiPhotoOffer) {
        if photo?.offer == offer {
            // Whole already means that it is being saved.
            if photo?.isWhole == false, let report = photo?.ask() { link?.send(.photo(id: offer.id, report)) }
            return
        }
        if savedPhoto == offer { link?.send(.photo(id: offer.id, .saved)); return }
        endPhoto(nil)
        if let problem = isUpdating ? .busy : PocketChibiPhotoTransfer.problem(offer) {
            link?.send(.photo(id: offer.id, .failed(problem)))
            return
        }
        trace("\(tag)picture \(offer.width)x\(offer.height) bytes=\(offer.bytes)")
        beginHold()
        var new = PocketChibiPhotoTransfer(offer)
        let report = new.start()
        photo = new
        photoHeardAt = .now
        link?.send(.photo(id: offer.id, report))
        photoWatch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self, self.photo?.isWhole == false else { return }
                let silence = ContinuousClock.now - self.photoHeardAt
                if silence > .seconds(20) { self.endPhoto(.failed(.timeout)); return }
                if silence > .seconds(1), let report = self.photo?.ask() { self.link?.send(.photo(id: offer.id, report)) }
            }
        }
    }

    private func receive(picture packet: Data) {
        guard let before = photo?.received, let step = photo?.receive(packet) else { return }
        if photo?.received != before { photoHeardAt = .now }
        switch step {
        case .none: break
        case let .report(.failed(reason)): endPhoto(.failed(reason))
        case let .report(report): if let photo { link?.send(.photo(id: photo.offer.id, report)) }
        case let .arrived(jpeg): Task { await keep(picture: jpeg) }
        }
    }

    /// It goes into Pocket Chibi's conversation, where the person can delete it. Nothing is asked about it.
    private func keep(picture jpeg: Data) async {
        guard let offer = photo?.offer else { return }
        _ = await StikiAccount.shared.hostedToken(refresh: false)
        guard let account = StikiAccount.shared.hostedAccount, let session else {
            if photo?.offer == offer { endPhoto(.failed(.signin)) }
            return
        }
        let name = String(localized: "Photo") + ".jpg"
        let kept = try? await PhoneAttachmentAccess.keep([PendingMessageAttachment(data: jpeg, name: name, mime: "image/jpeg", kind: .image)])
        // Cancelled, or the link went away, while the iPhone was reading it.
        guard photo?.offer == offer, let kept, session.appendPocketChibi(.init(role: .user, text: "", attachments: kept), account) else {
            PhoneAttachmentAccess.store.remove(Set((kept ?? []).map(\.id)))
            if photo?.offer == offer { endPhoto(.failed(.storage)) }
            return
        }
        savedPhoto = offer
        endPhoto(.saved)
    }

    /// `report` tells the device how it ended, if it does not know.
    private func endPhoto(_ report: PocketChibiPhotoReport?) {
        guard let ended = photo else { return }
        photoWatch?.cancel(); photoWatch = nil
        photo = nil
        if let report {
            trace("\(tag)picture ended \(report)")
            link?.send(.photo(id: ended.offer.id, report))
        }
        if works.isEmpty { endHold() }
    }

    // MARK: - Turns

    /// Everything one turn has running, so ending it ends all of it.
    @MainActor private final class Work {
        let turn: UInt16
        let transcriber: PocketChibiTranscriber
        let decode: (Data?) -> Data
        /// Nothing is sent before this is done.
        let connections: Task<Void, Never>?
        let pieces = AsyncStream<String>.makeStream()
        var tasks: [Task<Void, Never>] = []
        var quiet: Task<Void, Never>?
        var released = ContinuousClock.now
        var logged: Set<String> = []
        let began = ContinuousClock.now
        var frames = 0
        init(turn: UInt16, transcriber: PocketChibiTranscriber, decode: @escaping (Data?) -> Data, connections: Task<Void, Never>?) {
            self.turn = turn; self.transcriber = transcriber; self.decode = decode; self.connections = connections
        }
        func cancel() { transcriber.cancel(); pieces.continuation.finish(); quiet?.cancel(); tasks.forEach { $0.cancel() } }
        /// Whether the sound arrived as fast as it was spoken. Late sound means a slow link or a paused app.
        func reportSound() {
            guard logged.insert("sound").inserted else { return }
            trace("turn \(turn) sound=\(frames * PocketChibi.frameMilliseconds) ms in \((ContinuousClock.now - began) / .milliseconds(1)) ms")
        }
        /// Milliseconds since this speech began, once.
        func first(_ name: String) {
            guard logged.insert(name).inserted else { return }
            trace("turn \(turn) \(name) after ms=\(Int((ContinuousClock.now - began) / .milliseconds(1)))")
        }
        /// Milliseconds since the question ended, once per stage.
        func stage(_ name: String) {
            guard logged.insert(name).inserted else { return }
            let elapsed = (ContinuousClock.now - released).components
            let milliseconds = elapsed.seconds * 1000 + elapsed.attoseconds / 1_000_000_000_000_000
            trace("turn \(turn) \(name) ms=\(milliseconds)")
        }
    }

    private func run(_ effects: [PocketChibiTurn.Effect]) {
        for effect in effects {
            switch effect {
            case let .startListening(turn): begin(turn)
            case let .hear(turn, frames):
                guard let work = works[turn] else { continue }
                work.frames += frames.count
                work.transcriber.hear(frames.reduce(into: Data()) { $0 += work.decode($1) })
            case let .waitForFrames(turn):
                works[turn]?.tasks.append(Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(PocketChibi.drainMilliseconds))
                    guard !Task.isCancelled, let self else { return }
                    self.run(self.machine.handle(.drainElapsed(turn: turn)))
                })
            case let .endListening(turn):
                works[turn]?.reportSound()
                works[turn]?.released = .now
                works[turn]?.transcriber.finish()
            case let .ask(turn, text): answer(turn, text)
            case let .greet(turn):
                invitation.called(at: .now)
                say([PocketChibiWake.reply(language: language)], turn)
                works[turn]?.pieces.continuation.finish()
            case let .speak(turn, text): works[turn]?.pieces.continuation.yield(text)
            case let .send(message): link?.send(message)
            case .pump: pump()
            case .hush: invitation.hush()
            case let .stop(turn):
                works[turn]?.reportSound()
                works.removeValue(forKey: turn)?.cancel()
                turnEnded = .now
                trace("turn \(turn) ended")
                if works.isEmpty, photo == nil { endHold() }
            }
        }
    }

    private func pump() {
        if transfer != nil {
            while let link, link.canSendAudio, let packet = transfer?.nextPacket(limit: link.audioLimit) { link.sendAudio(packet) }
            if case .sending = updateStep, let progress = transfer?.progress { updateStep = .sending(progress) }
            return
        }
        while let link, link.canSendAudio, let packet = machine.nextPacket(limit: link.audioLimit) {
            link.sendAudio(packet)
            machine.turn.flatMap { works[$0] }?.stage("firstPacket")
        }
        run(machine.finishIfDrained())
    }

    private func fail(_ turn: UInt16, _ message: String) {
        guard machine.isOpen(turn) else { return }
        problem = message
        trace("turn \(turn) failed")
        run(machine.handle(.failed(turn: turn, message: message)))
    }

    /// What the person speaks and hears: their choice for the device, else the iPhone's language.
    private var language: String? {
        guard let chosen = settings?.language, !chosen.isEmpty else { return ScribeRealtime.language() }
        return chosen
    }

    private func begin(_ turn: UInt16) {
        problem = nil
        beginHold()
        guard let key = WalkieVoiceKey.read() else {
            fail(turn, String(localized: "Add an ElevenLabs key in Atomic, Settings, Voice mode. If the iPhone just restarted, unlock it first."))
            return
        }
        guard let decode = try? PocketChibiEncoder.decoder(glasses: isGlasses) else {
            fail(turn, String(localized: "This iPhone couldn't start its audio decoder."))
            return
        }
        machine.anyTalkInterrupts = anyTalkInterrupts
        let transcriber = PocketChibiTranscriber(key: key, language: language, eager: machine.isAside(turn)) { [weak self] result in
            guard let self, self.machine.isOpen(turn) else { return }
            switch result {
            case let .success(text):
                self.works[turn]?.stage("transcript")
                let began = self.works[turn]?.began ?? .now
                if self.machine.isAside(turn), self.devices.isTaken(for: self, began: began), PocketChibiWake.read(text, invited: false) != .stop {
                    trace("turn \(turn) answered by another device")
                    self.run(self.machine.handle(.elsewhere(turn: turn)))
                    return
                }
                let effects = self.machine.handle(.transcript(turn: turn, text: text, invited: self.isInvited(turn)))
                if effects.contains(where: { switch $0 { case .ask, .greet: true; default: false } }) { self.devices.answers(self, began: began) }
                if effects.contains(.hush) {
                    trace("turn \(turn) asked to be quiet")
                } else if effects.contains(.send(.done(turn: turn))) {
                    if let opening = PocketChibiWake.opening(of: text) { self.ignored = opening }
                    trace("turn \(turn) not a question, words=\(text.split(whereSeparator: \.isWhitespace).count) greeting=\(PocketChibiWake.greets(text))")
                }
                // One question per invitation.
                if effects.contains(where: { if case .ask = $0 { true } else { false } }) { self.invitation.used() }
                self.run(effects)
            case let .failure(error): trace("turn \(turn) hearing error"); self.fail(turn, error.message)
            }
        }
        trace("\(tag)turn \(turn) began, background time \(Int(min(UIApplication.shared.backgroundTimeRemaining, 999))) s, held \(hold != .invalid)")
        central?.readSignal()
        watchForPauses()
        let connections = renewConnections()
        let work = Work(turn: turn, transcriber: transcriber, decode: decode, connections: connections)
        works[turn] = work
        endWhenQuiet(work, words: false)
        transcriber.onWords = { [weak self, weak work] text in
            guard let self, let work, self.showsWords else { return }
            self.endWhenQuiet(work, words: true)
            work.first("words")
            let effects = self.machine.handle(.words(turn: work.turn, text: text, invited: self.isInvited(work.turn)))
            if effects.contains(where: { if case .send(.speakEnd) = $0 { true } else { false } }) { work.first("interrupted the answer") }
            self.run(effects)
        }
        work.tasks.append(Task { [weak self] in await self?.speak(work, key: key) })
        // Ready by the time the question ends.
        session?.phoneCapabilities.load()
        work.tasks.append(Task { [weak self] in
            await connections?.value
            guard !Task.isCancelled else { return }
            _ = await StikiAccount.shared.hostedToken(refresh: false)
            self?.session?.phoneCapabilities.prepareForPocketChibi()
        })
    }

    /// Background sound can keep the device recording long after the last word, so new words
    /// also decide when a question is over. Each new one starts the wait again.
    private func endWhenQuiet(_ work: Work, words: Bool) {
        let wait: Duration = words ? .milliseconds((settings?.pauseMilliseconds ?? 1200) + 1000) : .seconds(8)
        work.quiet?.cancel()
        work.quiet = Task { [weak self] in
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled, let self, self.showsWords else { return }
            let effects = self.machine.handle(.quiet(turn: work.turn, words: words))
            if !effects.isEmpty { trace("turn \(work.turn) \(words ? "words stopped" : "no words")") }
            self.run(effects)
        }
    }

    /// Notes when iOS stopped Atomic in the middle of a question.
    private func watchForPauses() {
        guard pauseWatch == nil else { return }
        pauseWatch = Task { [weak self] in
            var last = ContinuousClock.now
            while !Task.isCancelled, let self, !self.works.isEmpty || self.machine.phase != .idle {
                try? await Task.sleep(for: .seconds(1))
                let gap = ContinuousClock.now - last
                if gap > .seconds(3) { trace("paused for \(Int(gap / .seconds(1))) s") }
                last = .now
            }
            self?.pauseWatch = nil
        }
    }

    /// iOS closes network connections while Atomic is suspended. A question sent on one would fail
    /// and must not be sent twice, so the first turn after a rest starts with new ones.
    private func renewConnections() -> Task<Void, Never>? {
        guard mayHaveSlept, works.isEmpty, !devices.othersAreBusy(than: self), .now - turnEnded > .seconds(5) else { return nil }
        mayHaveSlept = !foreground
        session?.phoneCapabilities.forgetConnections()
        return Task {
            await HostedChatClient.shared.dropConnections()
            await PocketChibiSpeechClient.session.flush()
            trace("connections renewed")
        }
    }

    /// Turns each piece of the answer into audio, one after another.
    private func speak(_ work: Work, key: String) async {
        let turn = work.turn
        do {
            let encoder = try PocketChibiEncoder(glasses: isGlasses)
            let saved = UserDefaults.standard.string(forKey: WalkieVoicePrefs.voiceId) ?? ""
            let own = saved.isEmpty ? ElevenLabs.defaultVoiceId : saved
            for await piece in work.pieces.stream {
                // Asked per piece, so "mute" and "unmute" already apply to their own confirmation.
                guard settings?.speaks(at: PocketChibiTime.minute()) != false else { continue }
                let chosen = settings?.voiceID ?? ""
                let request = try ElevenLabs.streamRequest(text: piece, voiceId: chosen.isEmpty ? own : chosen, key: key, speed: Double(settings?.speed ?? 100) / 100, rate: encoder.rate)
                for try await pcm in PocketChibiSpeechClient.speech(request) {
                    try Task.checkCancellation()
                    work.stage("firstSpeech")
                    run(machine.handle(.encoded(turn: turn, frames: try encoder.encode(pcm))))
                }
            }
            try Task.checkCancellation()
            run(machine.handle(.encoded(turn: turn, frames: try encoder.finish())))
        } catch {
            guard !Task.isCancelled, machine.isOpen(turn) else { return }
            trace("turn \(turn) voice error \(type(of: error)) \((error as NSError).code)")
            // The answer stays readable on the device; only the voice is missing.
            problem = error.localizedDescription
            for await _ in work.pieces.stream {}
        }
        guard !Task.isCancelled else { return }
        run(machine.handle(.answered(turn: turn)))
    }

    /// Asks Chibi through the signed-in Chibitek chat. When that chat is not available to this
    /// person, a model on this iPhone answers. Nothing is ever sent to another provider.
    private func answer(_ turn: UInt16, _ question: String) {
        guard let work = works[turn] else { return }
        work.tasks.append(Task { [weak self] in
            guard let self else { return }
            if let reply = await PhoneTimerCenter.shared.answer(question, alone: true, waits: false) {
                guard !Task.isCancelled, self.works[turn] === work else { return }
                if let account = StikiAccount.shared.hostedAccount, let session = self.session {
                    session.appendPocketChibi(.init(role: .user, text: question), account)
                    session.appendPocketChibi(.init(role: .assistant, text: reply), account)
                }
                var sentences = PocketChibiSentences()
                self.say(sentences.finish(reply), turn)
                work.stage("answered")
                work.pieces.continuation.finish()
                return
            }
            do {
                await work.connections?.value
                _ = await StikiAccount.shared.hostedToken(refresh: false)
                guard let account = StikiAccount.shared.hostedAccount, let session = self.session else {
                    throw PocketChibiSpeechError(message: String(localized: "Open Atomic on your iPhone and sign in with Chibitek."))
                }
                try Task.checkCancellation()
                let current = { [weak self] in
                    self?.works[turn] === work && StikiAccount.shared.hostedAccount?.scope == account.scope
                }
                let history = Array(LocalChatLog.forModel(session.pocketChibiHistory(account)).suffix(20).drop { $0.role != .user })
                session.appendPocketChibi(.init(role: .user, text: question), account)
                var said: String?
                let computers = session.computerChibis(patience: .seconds(18))
                trace("turn \(turn) paired computers=\(computers.computers.count)")
                let instructions = PocketChibiToolPolicy.instructions(language: self.language, length: self.settings?.length ?? .short, device: self.deviceSummary, glasses: self.isGlasses, computers: computers.computers.map(\.name))
                let local = [self.settingsTool].compactMap { $0 } + PhoneLocalTool.chibis(computers, question: question)
                let system = session.phoneSystemPrompt() + "\n" + instructions
                let ask: (String) async throws -> String = { prompt in
                    var sentences = PocketChibiSentences()
                    let answer = try await HostedChatClient.shared.reply(messages: history + [.init(role: .user, text: prompt + PocketChibiToolPolicy.quickly)], system: system,
                        token: { refresh in await StikiAccount.shared.hostedToken(refresh: refresh) }) { text in
                        let text = PhoneAgent.prose(text)
                        guard current(), !text.isEmpty else { return }
                        work.stage("firstText")
                        self.say(sentences.update(text), turn)
                    }.text
                    guard current() else { return answer }
                    // Words before a tool request are spoken too, so the person hears that Chibi is on it.
                    let prose = PhoneAgent.prose(answer)
                    self.say(sentences.finish(prose), turn)
                    said = prose
                    return answer
                }
                let capabilities = session.phoneCapabilities
                capabilities.load()
                // Ponytail stays out: it is about writing code, and its closing "Skipped:" line would be read aloud.
                let needsOK = { [weak self] in
                    guard let self, current() else { return }
                    self.say([String(localized: "I need your OK in Atomic on your iPhone.")], turn)
                }
                let reply: String
                do {
                    reply = capabilities.hasCapabilities || !local.isEmpty || capabilities.webSearchOn
                        ? try await capabilities.run(question: question, promptLimit: 64 * 1024, policy: .pocketChibi, local: local, web: true, stillAuthorized: current, model: ask, needsOK: needsOK)
                        : try await ask(question)
                    self.answeredOnDevice = false
                } catch let error as HostedChatError where error == .unavailable || error == .notEntitled {
                    let turns = LocalChatLog(messages: history).turns
                    reply = try await capabilities.run(question: question, promptLimit: 8000, instructions: instructions, policy: .pocketChibi, local: local, stillAuthorized: current,
                                                       model: { try await session.pocketChibiOnDeviceReply($0, turns: turns) }, needsOK: needsOK)
                    self.answeredOnDevice = true
                }
                guard !Task.isCancelled, current() else { return }
                session.appendPocketChibi(.init(role: .assistant, text: reply), account)
                if reply != said {
                    var sentences = PocketChibiSentences()
                    self.say(sentences.finish(reply), turn)
                }
                work.stage("answered")
                work.pieces.continuation.finish()
            } catch {
                guard !Task.isCancelled else { return }
                trace("turn \(turn) chat error \(type(of: error)) \((error as NSError).code)")
                self.fail(turn, error.localizedDescription)
            }
        })
    }

    private func say(_ pieces: [String], _ turn: UInt16) {
        for piece in pieces { run(machine.handle(.say(turn: turn, text: piece))) }
    }

    // MARK: - Background time

    /// Bluetooth messages wake the app for a few seconds each; this covers the gaps between them.
    private func beginHold() {
        guard hold == .invalid else { return }
        hold = UIApplication.shared.beginBackgroundTask(withName: "pocket-chibi.turn") { [weak self] in trace("background time over"); self?.endHold() }
    }
    private func endHold() {
        guard hold != .invalid else { return }
        UIApplication.shared.endBackgroundTask(hold)
        hold = .invalid
    }
}

extension Session {
    /// One reply from a model on this iPhone: the person's chosen on-device model, then their other
    /// downloaded models from the smallest, then Apple Intelligence. A model that doesn't fit in
    /// memory now gives way to the next. Downloaded models need the GPU, which iOS gives only to an
    /// app on screen, so with the iPhone locked it is Apple Intelligence alone.
    func pocketChibiOnDeviceReply(_ prompt: String, turns: [OnDeviceTurn]) async throws -> String {
        await refreshOnDeviceAvailability()
        var failure: Error?
        if localModelID != "apple" || !onDeviceReady {
            await downloadedModels.refresh()
            let installed = DownloadableModel.catalog.filter { downloadedModels.installed.contains($0.id) }
                .sorted { ($0.id == localModelID ? 0 : 1, $0.downloadBytes) < ($1.id == localModelID ? 0 : 1, $1.downloadBytes) }
            for model in installed where UIApplication.shared.applicationState == .active {
                do {
                    let reply = try await whileOnScreen { try await self.downloadedModels.respond(model: model, question: prompt, turns: turns) }
                    log.info("on-device model=\(model.id, privacy: .public)")
                    return reply
                } catch {
                    try Task.checkCancellation()
                    log.info("on-device model=\(model.id, privacy: .public) could not answer")
                    if !(error is CancellationError) { failure = error }
                }
            }
        }
        guard onDeviceReady else {
            throw failure ?? PocketChibiSpeechError(message: String(localized: "Chibitek chat isn't available, and no on-device model can answer now. Open Atomic, or turn on Apple Intelligence."))
        }
        log.info("on-device model=apple")
        return try await onDevice.run(.standaloneAnswer(question: prompt), transcript: turns)
    }

    /// Runs `work` and cancels it when Atomic stops being the active app.
    private func whileOnScreen(_ work: @escaping @MainActor () async throws -> String) async throws -> String {
        let task = Task { @MainActor in try await work() }
        let observer = NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in task.cancel() }
        defer { NotificationCenter.default.removeObserver(observer) }
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }
}
