import Foundation

/// Standing instructions for cloud chats on This iPhone, so a provider knows what it
/// is, today's date and the person's time zone, as it would in its own app.
/// Add-on instructions shape how the model works; they never widen what it may do.
public enum PhoneChatInstructions {
    public static func system(addons: String? = nil, now: Date = Date(), timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "EEEE, MMMM d, yyyy, h:mm a"
        var text = """
        You are Atomic, the person's AI assistant, running directly on their iPhone. \
        It is \(formatter.string(from: now)) in \(timeZone.identifier). \
        Answer directly and clearly, and use Markdown when it helps. \
        Never claim to have done something you have not done.
        """
        if let addons = addons?.trimmingCharacters(in: .whitespacesAndNewlines), !addons.isEmpty {
            text += "\n<add-on>\n\(addons)\n</add-on>"
        }
        return text
    }
}
