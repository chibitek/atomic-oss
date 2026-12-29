// The Pocket Chibi link protocol, version 1. The contract is
// docs/pocket-chibi-ble.md in chibitek/pocket-chibi-firmware; change it there
// first. Everything here is pure so it is proven with `swift test`.
import Foundation

public enum PocketChibi {
    public static let version = 1
    public static let service = "7C1B0001-5A3E-4E0B-9C52-C41B17EC0DE5"
    public static let controlTX = "7C1B0002-5A3E-4E0B-9C52-C41B17EC0DE5"
    public static let controlRX = "7C1B0003-5A3E-4E0B-9C52-C41B17EC0DE5"
    public static let audioUplink = "7C1B0004-5A3E-4E0B-9C52-C41B17EC0DE5"
    public static let audioDownlink = "7C1B0005-5A3E-4E0B-9C52-C41B17EC0DE5"

    public static let maxControlBytes = 4096
    public static let frameMilliseconds = 20
    public static let uplinkRate = 16_000
    public static let downlinkRate = 24_000
    public static let downlinkBitRate = 24_000
    /// How long to wait for uplink frames that `ptt_up` says are missing.
    public static let drainMilliseconds = 500
    /// The longest press, 60 s, in frames.
    public static let maxUplinkFrames = 60_000 / frameMilliseconds
}

/// Which way a message travelled. Bluetooth is bonded and always preferred.
public enum PocketChibiLinkKind: String, Sendable { case bluetooth, lan }

public struct PocketChibiNetwork: Codable, Hashable, Sendable, Identifiable {
    public var id: String { ssid }
    public let ssid: String
    public let rssi: Int
    public let secure: Bool
    public init(ssid: String, rssi: Int, secure: Bool) { self.ssid = ssid; self.rssi = rssi; self.secure = secure }
}

public enum PocketChibiDeviceMessage: Equatable, Sendable {
    /// `model` is nil from the Waveshare device.
    case hello(version: Int, firmware: String, model: String? = nil)
    case status(battery: Int, charging: Bool)
    case settings(PocketChibiSettings)
    /// `wake` marks speech that is for Chibi only if it says "Hey Chibi".
    case pttDown(turn: UInt16, wake: Bool = false)
    case pttUp(turn: UInt16, frames: Int)
    case credit(turn: UInt16, upto: Int)
    case beat(turn: UInt16)
    case played(turn: UInt16)
    case cancel(turn: UInt16)
    case metric(turn: UInt16, firstAudioMilliseconds: Int)
    case wifiFound([PocketChibiNetwork])
    case wifiSaved(ssids: [String], error: String?)
    case update(PocketChibiUpdateReport)
    /// The person silenced this timer on the device.
    case timerStop(id: String)
    case photo(PocketChibiPhotoOffer)
    case photoCancel(id: UInt16)

    private struct Wire: Decodable {
        var t: String
        var v: Int?, fw: String?, model: String?
        var battery: Int?, charging: Bool?
        var turn: UInt16?, wake: Bool?, frames: Int?, upto: Int?, first_audio_ms: Int?
        var networks: [PocketChibiNetwork]?, ssids: [String]?, error: String?
        var state: String?, from: Int?, reason: String?, id: String?
    }

    /// nil for an unknown type or a message without its required fields.
    public static func decode(_ data: Data) -> PocketChibiDeviceMessage? {
        guard data.count <= PocketChibi.maxControlBytes else { return nil }
        // Pictures have a number as `id`, where timers have text.
        struct Picture: Decodable { let t: String, id: UInt16 }
        if let picture = try? JSONDecoder().decode(Picture.self, from: data) {
            if picture.t == "photo" { return (try? JSONDecoder().decode(PocketChibiPhotoOffer.self, from: data)).map { .photo($0) } }
            if picture.t == "photo_cancel" { return .photoCancel(id: picture.id) }
        }
        guard let wire = try? JSONDecoder().decode(Wire.self, from: data) else { return nil }
        switch wire.t {
        case "settings": return (try? JSONDecoder().decode(PocketChibiSettings.self, from: data)).map { .settings($0) }
        case "hello": return wire.v.map { .hello(version: $0, firmware: wire.fw ?? "", model: wire.model) }
        case "status":
            guard let battery = wire.battery, (0...100).contains(battery) else { return nil }
            return .status(battery: battery, charging: wire.charging ?? false)
        case "wifi_found": return wire.networks.map { .wifiFound($0) }
        case "wifi_saved": return wire.ssids.map { .wifiSaved(ssids: $0, error: wire.error) }
        case "timer_stop": return wire.id.map { .timerStop(id: $0) }
        case "update":
            switch wire.state {
            case "receiving":
                guard let upto = wire.upto, upto >= 0, wire.from ?? 0 >= 0 else { return nil }
                return .update(.receiving(upto: upto, from: wire.from))
            case "restarting": return .update(.restarting)
            case "failed": return .update(.failed(reason: wire.reason ?? ""))
            default: return nil
            }
        default: break
        }
        guard let turn = wire.turn else { return nil }
        switch wire.t {
        case "ptt_down": return .pttDown(turn: turn, wake: wire.wake ?? false)
        case "ptt_up": return wire.frames.flatMap { $0 >= 0 ? .pttUp(turn: turn, frames: $0) : nil }
        case "credit": return wire.upto.flatMap { $0 >= 0 ? .credit(turn: turn, upto: $0) : nil }
        case "beat": return .beat(turn: turn)
        case "played": return .played(turn: turn)
        case "cancel": return .cancel(turn: turn)
        case "metric": return wire.first_audio_ms.map { .metric(turn: turn, firstAudioMilliseconds: $0) }
        default: return nil
        }
    }

    /// Networks are managed only over the bonded Bluetooth link.
    public func allowed(over link: PocketChibiLinkKind) -> Bool {
        switch self {
        case .wifiFound, .wifiSaved: link == .bluetooth
        default: true
        }
    }
}

public enum PocketChibiPhoneMessage: Equatable, Sendable {
    case hello
    case thinking(turn: UInt16)
    /// What the person has said so far. `called` once that is known to be for Chibi.
    case words(turn: UInt16, text: String, called: Bool)
    case heard(turn: UInt16, text: String)
    case text(turn: UInt16, text: String)
    case speak(turn: UInt16)
    case speakEnd(turn: UInt16, frames: Int)
    case done(turn: UInt16)
    case error(turn: UInt16, text: String)
    case unpair
    case set(PocketChibiSettingsChange)
    case wifiScan
    case wifiAdd(ssid: String, password: String)
    case wifiRemove(ssid: String)
    case lan(PocketChibiLinkIdentity)
    /// Local time as minutes after midnight. The device has no clock of its own.
    case clock(minute: Int)
    case voices([PocketChibiVoice])
    case update(header: Data)
    case updateCancel
    /// Every timer, replacing what the device had. It counts down and rings by itself.
    case timers([PhoneTimer], now: Date)
    case photo(id: UInt16, PocketChibiPhotoReport)

    /// Networks, the link identity and the bond travel only over Bluetooth.
    public func allowed(over link: PocketChibiLinkKind) -> Bool {
        switch self {
        case .unpair, .wifiScan, .wifiAdd, .wifiRemove, .lan: link == .bluetooth
        default: true
        }
    }

    private var fields: [String: Any] {
        switch self {
        case .hello: ["t": "hello", "v": PocketChibi.version]
        case let .thinking(turn): ["t": "thinking", "turn": Int(turn)]
        case let .words(turn, text, called): ["t": "words", "turn": Int(turn), "text": String(text.suffix(160)), "called": called]
        case let .heard(turn, text): ["t": "heard", "turn": Int(turn), "text": text]
        case let .text(turn, text): ["t": "text", "turn": Int(turn), "text": text]
        case let .speak(turn): ["t": "speak", "turn": Int(turn), "rate": PocketChibi.downlinkRate, "frame_ms": PocketChibi.frameMilliseconds]
        case let .speakEnd(turn, frames): ["t": "speak_end", "turn": Int(turn), "frames": frames]
        case let .done(turn): ["t": "done", "turn": Int(turn)]
        case let .error(turn, text): ["t": "error", "turn": Int(turn), "text": text]
        case .unpair: ["t": "unpair"]
        case let .set(change): change.fields.merging(["t": "set"]) { $1 }
        case let .clock(minute): ["t": "clock", "minute": minute]
        case let .voices(voices): ["t": "voices", "voices": voices.prefix(PocketChibiVoice.maximum).map { ["id": $0.id, "name": $0.name] }]
        case let .update(header): ["t": "update", "header": header.base64EncodedString()]
        case .updateCancel: ["t": "update_cancel"]
        case let .timers(timers, now):
            ["t": "timers", "timers": timers.prefix(PhoneTimers.most).map {
                ["id": $0.key, "name": $0.label, "left_ms": max(0, Int($0.endsAt.timeIntervalSince(now) * 1000))] as [String: Any]
            }]
        case let .photo(id, report): report.fields.merging(["t": "photo", "id": Int(id)]) { $1 }
        case .wifiScan: ["t": "wifi_scan"]
        case let .wifiAdd(ssid, password): ["t": "wifi_add", "ssid": ssid, "password": password]
        case let .wifiRemove(ssid): ["t": "wifi_remove", "ssid": ssid]
        case let .lan(identity): ["t": "lan", "id": identity.id, "key": identity.key.base64EncodedString()]
        }
    }

    private static func json(_ fields: [String: Any]) -> Data {
        // Strings, integers and booleans only, so this cannot fail.
        (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data()
    }

    /// One or more JSON objects, each within the control limit. Reply text is
    /// split because the device appends it; other long text is shortened.
    public func encoded() -> [Data] {
        let whole = Self.json(fields)
        guard whole.count > PocketChibi.maxControlBytes, let text = fields["text"] as? String else { return [whole] }
        func piece(_ value: String) -> Data {
            var copy = fields; copy["text"] = value
            return Self.json(copy)
        }
        // JSON escapes one byte into at most six, so this always fits.
        var parts: [String] = [], current = "", size = 0
        for character in text {
            let width = String(character).utf8.count
            if size + width > 600, !current.isEmpty { parts.append(current); current = ""; size = 0 }
            // A single grapheme can be any length; the screen loses nothing real.
            guard width <= 600 else { continue }
            current.append(character); size += width
        }
        if !current.isEmpty { parts.append(current) }
        if case .text = self { return parts.map(piece) }
        return [piece(parts.first ?? "")]
    }
}

/// Splits a control message into fragments that fit one ATT value.
public enum PocketChibiFraming {
    static let first: UInt8 = 1, last: UInt8 = 2

    public static func fragments(_ message: Data, limit: Int) -> [Data] {
        let room = max(1, limit - 1)
        let bytes = [UInt8](message)
        guard !bytes.isEmpty, bytes.count <= PocketChibi.maxControlBytes else { return [] }
        return stride(from: 0, to: bytes.count, by: room).map { start in
            let end = min(start + room, bytes.count)
            let flags = (start == 0 ? first : 0) | (end == bytes.count ? last : 0)
            return Data([flags] + bytes[start..<end])
        }
    }
}

public struct PocketChibiReassembler: Sendable {
    private var buffer: Data?
    public init() {}

    /// The whole message once its last fragment arrives.
    public mutating func add(_ fragment: Data) -> Data? {
        guard let flags = fragment.first, flags & ~3 == 0 else { return nil }
        if flags & PocketChibiFraming.first != 0 { buffer = Data() }
        guard var message = buffer else { return nil }
        message.append(fragment.dropFirst())
        guard message.count <= PocketChibi.maxControlBytes else { buffer = nil; return nil }
        guard flags & PocketChibiFraming.last != 0 else { buffer = message; return nil }
        buffer = nil
        return message
    }
}
