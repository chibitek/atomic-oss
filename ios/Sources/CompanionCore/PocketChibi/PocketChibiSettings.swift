// What Pocket Chibi itself can change, and the one tool that lets a spoken
// request change it. The device keeps the values; this is the wire form.
import Foundation

public enum PocketChibiAnswerLength: String, Codable, CaseIterable, Sendable { case short, medium, long }
/// How readily a sound counts as someone talking.
public enum PocketChibiSensitivity: String, Codable, CaseIterable, Sendable { case low, medium, high }
public enum PocketChibiTextSize: String, Codable, CaseIterable, Sendable { case small, medium, large }

/// Someone who can speak for Chibi, as the device lists them.
public struct PocketChibiVoice: Equatable, Sendable {
    public static let maximum = 12
    public let id: String
    public let name: String

    /// nil when the device could not store the id. A long name is shortened.
    public init?(id: String, name: String) {
        guard !id.isEmpty, id.utf8.count <= 64 else { return nil }
        var short = ""
        for character in name where short.utf8.count + String(character).utf8.count <= 40 { short.append(character) }
        self.id = id; self.name = short
    }
}

public struct PocketChibiSettings: Codable, Equatable, Sendable {
    public static let volumeRange = 0.0...100, brightnessRange = 5.0...100, speedRange = 70.0...120, sleepRange = 15.0...600, pauseRange = 500.0...3000
    public var volume = 70
    public var muted = false
    public var brightness = 80
    public var sleepSeconds = 120
    public var textSize = PocketChibiTextSize.large
    public var voice = true
    public var sounds = true
    /// A live conversation answers only after "Hey Chibi". nil on a device whose software is too old for it.
    public var wake: Bool?
    /// Empty means the voice chosen for Atomic.
    public var voiceID = ""
    public var voiceName = ""
    /// Percent of the normal speed.
    public var speed = 100
    public var microphone = PocketChibiSensitivity.medium
    /// Silence that ends a question.
    public var pauseMilliseconds = 1200
    public var length = PocketChibiAnswerLength.short
    /// Empty means the iPhone's language.
    public var language = ""
    public var quiet = false
    /// Minutes after midnight.
    public var quietFrom = 22 * 60
    public var quietTo = 7 * 60

    public init() {}

    enum CodingKeys: String, CodingKey {
        case volume, muted, brightness, voice, sounds, wake, speed, length, language, quiet
        case sleepSeconds = "sleep_s", textSize = "text_size", voiceID = "voice_id", voiceName = "voice_name"
        case microphone = "mic", pauseMilliseconds = "pause_ms"
        case quietFrom = "quiet_from", quietTo = "quiet_to"
    }

    public func isQuiet(at minute: Int) -> Bool {
        guard quiet, quietFrom != quietTo else { return false }
        return quietFrom < quietTo ? (quietFrom..<quietTo).contains(minute) : minute >= quietFrom || minute < quietTo
    }

    /// Whether an answer should be turned into speech at all.
    public func speaks(at minute: Int) -> Bool { voice && !muted && volume > 0 && !isQuiet(at: minute) }

    /// Plain words for the model, so "a bit louder" has something to start from.
    public var summary: String {
        let quietHours = quiet ? "from \(PocketChibiTime.text(quietFrom)) to \(PocketChibiTime.text(quietTo))" : "off"
        return "volume \(volume), \(muted ? "muted" : "not muted"), brightness \(brightness), screen turns off after \(sleepSeconds) seconds, \(textSize.rawValue) text, answers \(voice ? "spoken and shown" : "shown as text only"), voice \(voiceID.isEmpty ? "same as Atomic" : voiceName), speaking speed \(speed), microphone sensitivity \(microphone.rawValue), waits \(pauseMilliseconds) ms of silence before answering, answer length \(length.rawValue), language \(language.isEmpty ? "same as the iPhone" : language), listening sounds \(sounds ? "on" : "off"), \(wake.map { "live conversation answers \($0 ? "only after Hey Chibi" : "everything it hears"), " } ?? "")quiet hours \(quietHours)"
    }
}

/// Times of day as "22:30" for the model and minutes after midnight on the wire.
public enum PocketChibiTime {
    public static func minute(of date: Date = .now, calendar: Calendar = .current) -> Int {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }
    static func text(_ minute: Int) -> String { String(format: "%02d:%02d", minute / 60, minute % 60) }
    static func parse(_ text: String) -> Int? {
        let parts = text.split(separator: ":", omittingEmptySubsequences: false).map { Int($0) }
        guard parts.count == 2, let hour = parts[0], let minute = parts[1], (0..<24).contains(hour), (0..<60).contains(minute) else { return nil }
        return hour * 60 + minute
    }
}

/// Only the fields that are present change.
public struct PocketChibiSettingsChange: Equatable, Sendable {
    public var volume: Int?
    public var muted: Bool?
    public var brightness: Int?
    public var sleepSeconds: Int?
    public var textSize: PocketChibiTextSize?
    public var voice: Bool?
    public var sounds: Bool?
    public var wake: Bool?
    public var voiceID: String?
    public var voiceName: String?
    public var speed: Int?
    public var microphone: PocketChibiSensitivity?
    public var pauseMilliseconds: Int?
    public var length: PocketChibiAnswerLength?
    public var language: String?
    public var quiet: Bool?
    public var quietFrom: Int?
    public var quietTo: Int?
    public init() {}

    var fields: [String: Any] {
        var fields: [String: Any] = [:]
        fields["volume"] = volume; fields["muted"] = muted; fields["brightness"] = brightness
        fields["sleep_s"] = sleepSeconds; fields["text_size"] = textSize?.rawValue; fields["voice"] = voice
        fields["sounds"] = sounds; fields["wake"] = wake; fields["voice_id"] = voiceID; fields["voice_name"] = voiceName
        fields["speed"] = speed; fields["length"] = length?.rawValue; fields["language"] = language
        fields["mic"] = microphone?.rawValue; fields["pause_ms"] = pauseMilliseconds
        fields["quiet"] = quiet; fields["quiet_from"] = quietFrom; fields["quiet_to"] = quietTo
        return fields
    }
}

public enum PocketChibiSettingsTool {
    public static let id = "pocket_chibi_settings"
    /// The languages both the device and the speech service offer by name. Empty is the iPhone's own.
    public static let languages = ["en", "es", "ja", "ko", "zh"]
    static let ownVoice = "same as Atomic"

    public static let tool = PhoneAgentTool(id: id, description: """
    Change the settings of the Pocket Chibi device the person is speaking through. Send only what they asked to change. \
    For a relative request such as louder or dimmer, move about 20 from the current value; for speaking speed, about 10. \
    If noise stops or interrupts Chibi, lower mic. If Chibi answers before they finish talking, raise pause_ms by about 800.
    """, schema: .object([
        "type": .string("object"),
        "properties": .object([
            "volume": number(PocketChibiSettings.volumeRange), "muted": flag("true silences the speaker"), "brightness": number(PocketChibiSettings.brightnessRange),
            "sleep_s": number(PocketChibiSettings.sleepRange), "text_size": choice(PocketChibiTextSize.allCases.map(\.rawValue)),
            "voice": flag("false shows answers as text without speaking"),
            "sounds": flag("the short sounds when listening starts and stops"),
            "wake": flag("true makes a live conversation answer only after the person says Hey Chibi; false answers everything it hears"),
            "speaker": text("whose voice Chibi uses: one of the voice names listed for Pocket Chibi, or \"\(ownVoice)\""),
            "speed": number(PocketChibiSettings.speedRange), "length": choice(PocketChibiAnswerLength.allCases.map(\.rawValue)),
            "mic": choice(PocketChibiSensitivity.allCases.map(\.rawValue)), "pause_ms": number(PocketChibiSettings.pauseRange),
            "language": choice(languages + ["iphone"]),
            "quiet": flag("quiet hours: no sound and a dim screen"),
            "quiet_from": text("start of quiet hours as 24-hour HH:MM"), "quiet_to": text("end of quiet hours as 24-hour HH:MM"),
        ]),
    ]))

    private static func number(_ range: ClosedRange<Double>) -> PhoneToolJSON {
        .object(["type": .string("integer"), "minimum": .number(range.lowerBound), "maximum": .number(range.upperBound)])
    }
    private static func flag(_ meaning: String) -> PhoneToolJSON {
        .object(["type": .string("boolean"), "description": .string(meaning)])
    }
    private static func text(_ meaning: String) -> PhoneToolJSON {
        .object(["type": .string("string"), "description": .string(meaning)])
    }
    private static func choice(_ values: [String]) -> PhoneToolJSON {
        .object(["type": .string("string"), "enum": .array(values.map { .string($0) })])
    }

    /// nil when nothing valid was asked for, or anything unknown was.
    public static func change(from arguments: [String: PhoneToolJSON], voices: [PocketChibiVoice] = []) -> PocketChibiSettingsChange? {
        guard !arguments.isEmpty else { return nil }
        var change = PocketChibiSettingsChange()
        for (name, value) in arguments {
            switch (name, value) {
            case let ("volume", .number(number)): change.volume = whole(number, PocketChibiSettings.volumeRange)
            case let ("brightness", .number(number)): change.brightness = whole(number, PocketChibiSettings.brightnessRange)
            case let ("sleep_s", .number(number)): change.sleepSeconds = whole(number, PocketChibiSettings.sleepRange)
            case let ("speed", .number(number)): change.speed = whole(number, PocketChibiSettings.speedRange)
            case let ("pause_ms", .number(number)): change.pauseMilliseconds = whole(number, PocketChibiSettings.pauseRange)
            case let ("muted", .bool(flag)): change.muted = flag
            case let ("voice", .bool(flag)): change.voice = flag
            case let ("sounds", .bool(flag)): change.sounds = flag
            case let ("wake", .bool(flag)): change.wake = flag
            case let ("quiet", .bool(flag)): change.quiet = flag
            case let ("length", .string(text)):
                guard let length = PocketChibiAnswerLength(rawValue: text) else { return nil }
                change.length = length
            case let ("mic", .string(text)):
                guard let level = PocketChibiSensitivity(rawValue: text) else { return nil }
                change.microphone = level
            case let ("text_size", .string(text)):
                guard let size = PocketChibiTextSize(rawValue: text) else { return nil }
                change.textSize = size
            case let ("language", .string(text)):
                guard text == "iphone" || languages.contains(text) else { return nil }
                change.language = text == "iphone" ? "" : text
            case let ("quiet_from", .string(text)):
                guard let minute = PocketChibiTime.parse(text) else { return nil }
                change.quietFrom = minute
            case let ("quiet_to", .string(text)):
                guard let minute = PocketChibiTime.parse(text) else { return nil }
                change.quietTo = minute
            case let ("speaker", .string(text)):
                if text.caseInsensitiveCompare(ownVoice) == .orderedSame {
                    change.voiceID = ""; change.voiceName = ""
                } else {
                    guard let voice = voices.first(where: { $0.name.caseInsensitiveCompare(text) == .orderedSame }) else { return nil }
                    change.voiceID = voice.id; change.voiceName = voice.name
                }
            default: return nil
            }
        }
        // Asking for the hours is asking for them to be on.
        if change.quietFrom != nil || change.quietTo != nil { change.quiet = change.quiet ?? true }
        return change
    }
    private static func whole(_ number: Double, _ range: ClosedRange<Double>) -> Int {
        number.isNaN ? Int(range.lowerBound) : Int(min(max(number, range.lowerBound), range.upperBound).rounded())
    }
}
