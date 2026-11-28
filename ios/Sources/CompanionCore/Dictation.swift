// Composer dictation, the half that has no microphone.
//
// The Speech session lives in the app target — it needs AVFoundation and a
// device. What lives here is the contract between that session and the text
// field, because that is where the decisions are and where they can be
// tested without a phone:
//
// - Partials *replace* each other after the text that was already in the
//   composer. They never stack. The desktop helper works the same way
//   (`src/components/Composer.tsx`): the base is frozen when the mic goes
//   on, and every transcript line is `base + " " + spoken`.
// - Across utterances, finished text is committed once and never touched
//   again (`DictationTranscript`). Only the live utterance is replaced.
// - The recognizer's locale is the user's language, not a hardcoded
//   English. A French speaker talking to an en-US recognizer gets
//   nonsense, which is how this went wrong on the desktop the first time
//   (`electron/resources/speech-helper.swift`). Same candidate list here.
import Foundation

public enum Dictation {
    private static let maximumPreferredLanguages = 3

    /// Combine already-typed composer text with the current transcript.
    ///
    /// `base` is whatever was in the field when listening started, frozen
    /// for the session. Pass that every time, not the live draft — passing
    /// the live draft would append each partial onto the last one.
    public static func draft(base: String, transcript: String) -> String {
        let typed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        if spoken.isEmpty { return typed }
        if typed.isEmpty { return spoken }
        return "\(typed) \(spoken)"
    }

    /// Locales to try, in order. First available recognizer wins.
    ///
    /// Preferred languages, then the current locale, then en-US as a last
    /// resort so a device with no speech support for the user's language
    /// still has something to attempt rather than failing closed with no
    /// explanation.
    public static func localeCandidates(
        preferredLanguages: [String] = Locale.preferredLanguages,
        current: Locale = .current
    ) -> [Locale] {
        var seen = Set<String>()
        var result: [Locale] = []
        func add(_ locale: Locale) {
            // "en-US" and "en_US" are the same recognizer. Canonicalize so
            // the fallback does not add a duplicate of a locale we already
            // tried under a different identifier spelling.
            let key = canonicalIdentifier(locale)
            guard seen.insert(key).inserted else { return }
            result.append(locale)
        }
        for language in preferredLanguages.prefix(maximumPreferredLanguages) {
            add(Locale(identifier: language))
        }
        add(current)
        add(Locale(identifier: "en-US"))
        return result
    }

    /// Lowercased BCP-47 with underscores, so `en-US` and `en_US` collide.
    public static func canonicalIdentifier(_ locale: Locale) -> String {
        locale.identifier.lowercased().replacingOccurrences(of: "-", with: "_")
    }
}

/// The words spoken since the mic went on, split into what is finished and
/// what the recognizer is still revising.
///
/// `SFSpeechRecognizer` reports the whole current utterance on every partial,
/// and after a pause it starts the next utterance from empty. So a partial
/// always *replaces* the live utterance, and an utterance is committed exactly
/// once when it ends. Committed text is never rewritten or re-appended.
///
/// The old merge compared each partial to everything said so far. When the
/// recognizer re-punctuated its own opening words ("Either either" to
/// "Either, either") the prefix check failed and the partial was appended,
/// and from then on every partial was appended ("Either either get Either
/// either get rid ..."). When a new utterance shared two opening words with a
/// short transcript, it replaced everything said before it.
public struct DictationTranscript: Equatable, Sendable {
    /// Finished utterances. Append-only.
    public private(set) var committed = ""
    /// The utterance the recognizer is still revising.
    public private(set) var live = ""
    /// Last committed result, until the next utterance starts.
    private var closed = ""

    public init() {}

    /// What the composer shows after the frozen base.
    public var text: String { Dictation.draft(base: committed, transcript: live) }

    /// Apply one recognizer result.
    ///
    /// `endsUtterance` is true when the recognizer says this utterance is
    /// done (`isFinal`, or the result carries `speechRecognitionMetadata`).
    /// The next partial then starts a new utterance.
    public mutating func apply(_ partial: String, endsUtterance: Bool) {
        let partial = partial.trimmingCharacters(in: .whitespacesAndNewlines)
        if !partial.isEmpty && !(live.isEmpty && partial == closed) {
            // Backstop for a reset the recognizer did not announce: a
            // revision keeps most of the utterance, a fresh one starts short.
            if Self.startsNewUtterance(previous: live, next: partial) { commit() }
            live = partial
            closed = ""
        }
        if endsUtterance { commit() }
    }

    /// Move the live utterance into the committed text.
    public mutating func commit() {
        guard !live.isEmpty else { return }
        closed = live
        committed = Dictation.draft(base: committed, transcript: live)
        live = ""
    }

    static func startsNewUtterance(previous: String, next: String) -> Bool {
        let old = words(previous), new = words(next)
        guard !old.isEmpty else { return false }
        if new.count * 2 < old.count { return true }
        return new.count < old.count && new.first != old.first
    }

    /// Lowercased words without punctuation, so "Either," matches "either".
    static func words(_ text: String) -> [String] {
        text.lowercased()
            .split(whereSeparator: { $0.isWhitespace })
            .map { $0.filter { $0.isLetter || $0.isNumber } }
            .filter { !$0.isEmpty }
    }
}
