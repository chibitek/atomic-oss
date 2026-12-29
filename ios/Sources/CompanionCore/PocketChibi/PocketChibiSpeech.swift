// Speech in and out for a Pocket Chibi turn: ElevenLabs Scribe Realtime wire
// messages, and cutting a streaming reply into pieces worth speaking.
import Foundation

public enum ScribeRealtime {
    public static let model = "scribe_v2_realtime"
    static let sampleRate = PocketChibi.uplinkRate
    /// Scribe takes 0.1 to 1 second per chunk.
    static let chunkBytes = sampleRate / 10 * 2
    /// It starts transcribing after two seconds of audio, so a short press is padded.
    static let minimumBytes = sampleRate * 2 * 2
    /// It commits by itself after about 36 seconds. Committing first keeps the count known.
    static let segmentBytes = sampleRate * 25 * 2

    /// The iPhone's first language, as the code Scribe expects. Without one it
    /// guesses from the audio, and a short "hello" can come back in Russian.
    public static func language(preferred: [String] = Locale.preferredLanguages) -> String? {
        guard let code = preferred.first.flatMap({ Locale(identifier: $0).language.languageCode?.identifier }) else { return nil }
        return ["nb", "nn"].contains(code) ? "no" : code
    }

    public static func request(key: String, language: String?) -> URLRequest {
        var parts = URLComponents(string: "wss://api.elevenlabs.io/v1/speech-to-text/realtime")!
        parts.queryItems = [.init(name: "model_id", value: model), .init(name: "audio_format", value: "pcm_16000"),
                            .init(name: "commit_strategy", value: "manual")]
        if let language { parts.queryItems?.append(.init(name: "language_code", value: language)) }
        var request = URLRequest(url: parts.url!)
        request.setValue(key, forHTTPHeaderField: "xi-api-key")
        return request
    }

    /// Read before the first sound, so the name is more likely to be written as Chibi. Scribe wants under 50 characters.
    public static func context(language: String?) -> String {
        switch language?.prefix(2) {
        case "es": "Mi asistente se llama Chibi."
        case "ja": "アシスタントの名前はチビです。"
        case "ko": "내 비서 이름은 치비예요."
        case "zh": "我的助手叫 Chibi。"
        default: "My assistant's name is Chibi."
        }
    }

    static func chunk(_ pcm: Data, commit: Bool, context: String? = nil) -> String {
        var body: [String: Any] = ["message_type": "input_audio_chunk", "audio_base_64": pcm.base64EncodedString(),
                                   "commit": commit, "sample_rate": sampleRate]
        if let context { body["previous_text"] = context }
        return String(decoding: (try? JSONSerialization.data(withJSONObject: body, options: .sortedKeys)) ?? Data(), as: UTF8.self)
    }

    public enum ServerEvent: Equatable, Sendable {
        case partial(String), committed(String), failed(code: String), other

        public static func decode(_ text: String) -> ServerEvent {
            guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
                  let type = object["message_type"] as? String else { return .other }
            if type == "committed_transcript" { return .committed(spoken(object["text"])) }
            if type == "partial_transcript" { return .partial(spoken(object["text"])) }
            if ["session_started", "committed_transcript_with_timestamps", "warning"].contains(type) { return .other }
            return object["error"] == nil ? .other : .failed(code: type)
        }

        /// Scribe writes sounds in brackets, such as "(dog barking)". Nobody said those.
        private static func spoken(_ text: Any?) -> String {
            (text as? String ?? "")
                .replacingOccurrences(of: #"[(\[（【*][^)\]）】*]*(?:[)\]）】*]|$)"#, with: " ", options: .regularExpression)
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }
    }

    /// Words for the person. The server's own text is never shown or logged.
    public static func message(for code: String) -> String {
        switch code {
        case "auth_error": "ElevenLabs refused the key. Check it in Atomic, Settings, Voice mode."
        case "quota_exceeded", "resource_exhausted": "ElevenLabs is out of credit."
        case "rate_limited", "commit_throttled", "queue_overflow": "ElevenLabs is busy. Try again in a moment."
        case "unaccepted_terms": "Accept the ElevenLabs terms at elevenlabs.io first."
        default: "Couldn't understand the audio. Try again."
        }
    }
}

/// Turns PCM into Scribe messages and collects what it commits.
public struct ScribeSession: Sendable {
    private var pending = Data()
    private var total = 0, segment = 0, commits = 0
    private var transcripts: [String] = []
    private var ended = false
    /// Sent once: Scribe refuses it after the first chunk.
    private var context: String?
    /// With `eager`, silence goes ahead of the voice, so that Scribe does not wait for two seconds of talk
    /// before its first words. A short "stop" would come through too late otherwise.
    public init(context: String? = nil, eager: Bool = false) {
        self.context = context
        if eager { pending = Data(count: ScribeRealtime.minimumBytes) }
    }

    public mutating func add(_ pcm: Data) -> [String] {
        guard !ended else { return [] }
        pending.append(pcm)
        var messages: [String] = []
        while pending.count >= ScribeRealtime.chunkBytes {
            let chunk = Data(pending.prefix(ScribeRealtime.chunkBytes))
            pending = Data(pending.dropFirst(ScribeRealtime.chunkBytes))
            total += chunk.count; segment += chunk.count
            messages.append(ScribeRealtime.chunk(chunk, commit: false, context: context))
            context = nil
            if segment >= ScribeRealtime.segmentBytes { messages.append(commit()) }
        }
        return messages
    }

    /// The last audio, padded where Scribe needs it, then the final commit.
    public mutating func finish() -> [String] {
        guard !ended else { return [] }
        var tail = pending.count
        if tail > 0 { tail = ScribeRealtime.chunkBytes }
        tail += max(0, ScribeRealtime.minimumBytes - total - tail)
        var messages = add(Data(count: tail - pending.count))
        ended = true
        if segment > 0 { messages.append(commit()) }
        return messages
    }

    /// The whole transcript once every commit has been answered.
    public mutating func committed(_ text: String) -> String? {
        transcripts.append(text.trimmingCharacters(in: .whitespacesAndNewlines))
        return transcript
    }
    public var transcript: String? {
        ended && transcripts.count >= commits ? transcripts.filter { !$0.isEmpty }.joined(separator: " ") : nil
    }

    private mutating func commit() -> String {
        commits += 1; segment = 0
        return ScribeRealtime.chunk(Data(), commit: true)
    }
}

/// Cuts a growing reply into pieces at sentence ends, so speech starts with
/// the first sentence instead of after the last.
public struct PocketChibiSentences: Sendable {
    /// Later pieces are longer: more context sounds better, and nobody is waiting.
    static let firstMinimum = 8, laterMinimum = 60, maximum = 320
    private var consumed = 0
    private var started = false
    private static let abbreviations: Set<String> = ["mr", "mrs", "ms", "dr", "st", "vs", "etc", "e.g", "i.e", "inc", "jr", "sr", "prof", "approx"]
    public init() {}

    /// `reply` is everything received so far, not just the newest part.
    public mutating func update(_ reply: String) -> [String] { cut(reply, final: false) }
    public mutating func finish(_ reply: String) -> [String] { cut(reply, final: true) }

    private mutating func cut(_ reply: String, final: Bool) -> [String] {
        var rest = Array(reply.dropFirst(consumed))
        var pieces: [String] = []
        while let end = boundary(rest, final: final) {
            consumed += end
            let spoken = Walkie.speakable(String(rest[..<end]), limit: .max)
            rest.removeFirst(end)
            guard !spoken.isEmpty else { continue }
            started = true
            pieces.append(spoken)
        }
        return pieces
    }

    private func boundary(_ text: [Character], final: Bool) -> Int? {
        guard !text.isEmpty else { return nil }
        let minimum = started ? Self.laterMinimum : Self.firstMinimum
        var ticks = 0, inCode = false, lastSpace: Int?
        for index in text.indices {
            let character = text[index]
            ticks = character == "`" ? ticks + 1 : 0
            if ticks == 3 { inCode.toggle(); ticks = 0 }
            // A code block is replaced by two words, so it must arrive whole.
            guard !inCode else { continue }
            if character.isWhitespace { lastSpace = index }
            if index + 1 >= minimum {
                if character.isNewline { return index + 1 }
                if "。！？".contains(character) { return index + 1 }
                if ".!?…".contains(character), index + 1 < text.count, text[index + 1].isWhitespace,
                   character != "." || !Self.midSentence(text[..<index]) { return index + 1 }
            }
            if index + 1 >= Self.maximum, let space = lastSpace { return space + 1 }
        }
        return final ? text.count : nil
    }

    /// "Dr." and the "1." of a list are not the end of a sentence.
    private static func midSentence(_ before: ArraySlice<Character>) -> Bool {
        let word = String(before.reversed().prefix { !$0.isWhitespace }.reversed()).lowercased()
        let start = before.dropLast(word.count).last
        if !word.isEmpty, word.allSatisfy(\.isNumber) { return start == nil || start!.isNewline }
        return abbreviations.contains(word) || (word.count == 1 && word != "i" && word.first!.isLetter)
    }
}
