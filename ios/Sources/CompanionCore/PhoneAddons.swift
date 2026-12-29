import Foundation

/// The Mac's add-on catalog (shared/addons.ts), as seen from This iPhone.
/// Only instruction-based add-ons can run here; the rest need a shell or a browser.
public struct PhoneAddon: Identifiable, Sendable {
    public let id: String
    public let name: String
    public let description: String
    public let version: String
    public let license: String
    public let onPhone: Bool
}

public enum PhoneAddons {
    public static let catalog: [PhoneAddon] = [
        .init(id: "ponytail", name: "Ponytail", description: "Steers the model toward the smallest change that works: no extra abstractions, the standard library first, and never cutting validation, security or accessibility.", version: "5.4.0", license: "MIT", onPhone: true),
        .init(id: "github-threat-recon", name: "GitHub threat review", description: "Scans skills, MCP servers and add-ons for backdoors, prompt injection and supply-chain risk before they are installed.", version: "1.2.0", license: "Apache-2.0", onPhone: false),
        .init(id: "impeccable", name: "Impeccable", description: "Checks web pages and UI code for AI design slop with a rule-based detector.", version: "4.7.0", license: "Apache-2.0", onPhone: false),
        .init(id: "reticle", name: "Reticle", description: "Lets bots check that a web or Electron app they changed really works.", version: "3.3.0", license: "FSL-1.1-ALv2", onPhone: false),
        .init(id: "rtk", name: "RTK", description: "Shortens long command output before a bot reads it, so bots use fewer tokens.", version: "0.50.0", license: "Apache-2.0", onPhone: false),
        .init(id: "skillspector", name: "SkillSpector", description: "Scans a skill for prompt injection, data theft and risky scripts before it is installed.", version: "2.12.0", license: "Apache-2.0", onPhone: false),
        .init(id: "ui-skills", name: "UI design skills", description: "A reviewed library of interface, motion and accessibility skills for design and front-end work.", version: "0.2.4", license: "MIT and Apache-2.0", onPhone: true),
    ]
    /// Same heading the Mac uses for engines that take Ponytail as instructions.
    public static let ponytailTitle = "PONYTAIL MODE ACTIVE — level: full"
    public static let ponytailSkills = ["ponytail-audit", "ponytail-debt", "ponytail-gain", "ponytail-help", "ponytail-review"]
    /// The ten UI skills that fit a phone (Addons/ui-skills); the Mac has the full library.
    public static let uiSkills = [
        "apple-design", "better-colors", "better-typography", "fixing-accessibility", "frontend-design",
        "improve-ui", "interaction-design", "make-interfaces-feel-better", "swiftui-ui-patterns", "wcag-audit-patterns",
    ]

    /// A SKILL.md body with its YAML front matter removed, otherwise unchanged.
    public static func body(_ skillMD: String) -> String {
        guard skillMD.hasPrefix("---\n"), let end = skillMD.range(of: "\n---\n", range: skillMD.index(skillMD.startIndex, offsetBy: 4)..<skillMD.endIndex) else {
            return skillMD.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return String(skillMD[end.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    public static func ponytailInstructions(_ skillMD: String) -> String { "\(ponytailTitle)\n\n\(body(skillMD))" }
}
