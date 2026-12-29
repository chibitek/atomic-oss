// The on-device reply voice: LFM2.5-Audio reading a reply aloud when
// ElevenLabs is not set up or does not answer. The pieces here carry no
// model code, so they test with `swift test` alone.
import Foundation
import NaturalLanguage

public enum LocalVoice {
    public static let enabledKey = "walkie.localVoice"
    public static let speakerKey = "walkie.localVoiceSpeaker"

    /// The four voices Liquid AI ships, chosen by the exact system prompt
    /// from the liquid-audio README.
    public enum Speaker: String, CaseIterable, Sendable {
        case usFemale, usMale, ukFemale, ukMale
        public var prompt: String {
            switch self {
            case .usFemale: "Perform TTS. Use the US female voice."
            case .usMale: "Perform TTS. Use the US male voice."
            case .ukFemale: "Perform TTS. Use the UK female voice."
            case .ukMale: "Perform TTS. Use the UK male voice."
            }
        }
    }

    /// The model reads English only. Short or unclear text counts as English
    /// so "OK." still gets a voice; text in another language goes to the
    /// phone's own voice, which can read it.
    public static func canRead(_ text: String) -> Bool {
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        guard let (language, confidence) = recognizer.languageHypotheses(withMaximum: 1).first else { return true }
        return language == .english || confidence < 0.5
    }

    /// 16-bit mono PCM in a WAV container, which AVAudioPlayer plays from memory.
    public static func wav(samples: [Float], sampleRate: Int) -> Data {
        var data = Data()
        func append<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
        let payload = UInt32(samples.count * 2)
        data.append(contentsOf: Array("RIFF".utf8)); append(UInt32(36) + payload)
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8)); append(UInt32(16))
        append(UInt16(1)); append(UInt16(1))
        append(UInt32(sampleRate)); append(UInt32(sampleRate * 2))
        append(UInt16(2)); append(UInt16(16))
        data.append(contentsOf: Array("data".utf8)); append(payload)
        data.reserveCapacity(data.count + samples.count * 2)
        for sample in samples {
            let clamped = sample.isFinite ? max(-1, min(1, sample)) : 0
            append(Int16((clamped * Float(Int16.max)).rounded()))
        }
        return data
    }
}
