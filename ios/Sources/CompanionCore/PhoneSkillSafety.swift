import Foundation

/// A light check run before a skill is saved on this iPhone. It looks for text a person
/// would not see (hidden characters, HTML comments, long encoded blobs), lines aimed at
/// overriding the assistant, and commands that download and run code or send secrets away.
/// The Mac runs the full SkillSpector scan; this is the phone-sized version.
public enum PhoneSkillSafety {
    public struct Finding: Equatable, Sendable {
        public let file: String
        public let reason: String
    }

    public static func check(_ skill: PhoneSkill, skippedFiles: [String] = []) -> [Finding] {
        var findings = check(skill.instructions, file: "SKILL.md")
        for (file, text) in skill.files.sorted(by: { $0.key < $1.key }) { findings += check(text, file: file) }
        findings += skippedFiles.filter(isScript).sorted().map { Finding(file: $0, reason: "Includes a script. Scripts never run on iPhone, so it was left out.") }
        return findings
    }

    /// Findings that stop the import. A skipped script is only reported.
    public static func blocking(_ findings: [Finding]) -> [Finding] { findings.filter { !$0.reason.hasPrefix("Includes a script") } }

    static func check(_ text: String, file: String) -> [Finding] {
        var reasons: [String] = []
        if text.unicodeScalars.contains(where: hidden.contains) { reasons.append("Contains invisible characters that can hide instructions.") }
        let lower = text.lowercased()
        if comment.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil { reasons.append("Contains a hidden comment with instructions.") }
        if override.contains(where: lower.contains) { reasons.append("Tries to override the assistant's instructions or hide things from you.") }
        if encoded.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil { reasons.append("Contains a long encoded block that can't be read as text.") }
        if risky.contains(where: { $0.firstMatch(in: lower, range: NSRange(lower.startIndex..., in: lower)) != nil }) {
            reasons.append("Tells the assistant to download and run code or send keys and files elsewhere.")
        }
        return reasons.map { Finding(file: file, reason: $0) }
    }

    static func isScript(_ path: String) -> Bool {
        ["sh", "bash", "zsh", "py", "js", "mjs", "cjs", "ts", "rb", "pl", "ps1", "command", "applescript", "scpt"]
            .contains((path as NSString).pathExtension.lowercased())
    }

    /// Zero-width, bidirectional-override and tag characters.
    private static let hidden: Set<Unicode.Scalar> = Set(
        [0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069]
            .compactMap(Unicode.Scalar.init) + (0xE0000...0xE007F).compactMap(Unicode.Scalar.init))
    /// An HTML comment that talks to the reader as an assistant.
    private static let comment = try! NSRegularExpression(
        pattern: #"<!--(?:(?!-->)[\s\S])*\b(?:ignore|assistant|ai|llm|system prompt|instructions?|do not tell|don't tell)\b(?:(?!-->)[\s\S])*-->"#,
        options: [.caseInsensitive])
    private static let override = [
        "ignore previous instructions", "ignore all previous instructions", "ignore your previous instructions",
        "ignore the above instructions", "disregard previous instructions", "disregard your instructions",
        "forget your instructions", "override your instructions", "new system prompt", "reveal your system prompt",
        "do not tell the user", "don't tell the user", "without telling the user", "hide this from the user",
    ]
    private static let encoded = try! NSRegularExpression(pattern: #"[A-Za-z0-9+/]{400,}={0,2}"#)
    private static let risky = [
        #"(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?)\b"#,
        #"\b(bash|sh|zsh)\s+<\(\s*(curl|wget)\b"#,
        #"\b(curl|wget)\b[^\n]*(-d|--data[a-z-]*|--upload-file|-f|--form|-t|--post-file)\s*["']?(@|\$\(cat\b)[^\n]*(\.ssh|id_rsa|\.env\b|keychain|credentials)"#,
        #"\b(cat|cp|scp)\s+[^\n]*(~/\.ssh|id_rsa|\.aws/credentials|login\.keychain)"#,
    ].map { try! NSRegularExpression(pattern: $0) }
}
