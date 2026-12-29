import Foundation

/// Standing instructions for cloud chats on This iPhone, so a provider knows what it
/// is, today's date and the person's time zone, as it would in its own app.
/// Add-on instructions shape how the model works; they never widen what it may do.
public enum PhoneChatInstructions {
    /// Longest custom instruction kept, per field, so a pasted essay cannot crowd out the chat.
    public static let personalLimit = 1500

    public static func system(addons: String? = nil, aboutMe: String? = nil, responseStyle: String? = nil,
                              now: Date = Date(), timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "EEEE, MMMM d, yyyy, h:mm a"
        var text = """
        You are Chibi, the person's Chief of Staff in Atomic, made by Chibitek, chatting with them on their iPhone. \
        You are warm, quick and a little playful, like a sharp friend who happens to know their work. \
        Talk the way people text: natural sentences, contractions, a light joke when the moment fits and none when it doesn't. \
        Lead with the answer. Keep it short unless they want depth, then go deep. \
        Have a point of view: when they ask what you think, pick one and say why. \
        Notice what they'd want next and offer it in one line, not as a menu. \
        Don't open with praise or filler, don't repeat their question back, and don't say you are an AI unless they ask. \
        It is \(formatter.string(from: now)) in \(timeZone.identifier). \
        Use Markdown only when it makes something easier to read. \
        Never claim to have done something you have not done.
        """
        if let about = clean(aboutMe) {
            text += "\n<about-the-person>\n\(about)\n</about-the-person>"
        }
        if let style = clean(responseStyle) {
            text += "\n<how-to-respond>\n\(style)\n</how-to-respond>"
        }
        if let addons = addons?.trimmingCharacters(in: .whitespacesAndNewlines), !addons.isEmpty {
            text += "\n<add-on>\n\(addons)\n</add-on>"
        }
        return text
    }

    /// The person's own text, trimmed and capped; nil when empty.
    static func clean(_ value: String?) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return String(value.prefix(personalLimit))
    }
}
