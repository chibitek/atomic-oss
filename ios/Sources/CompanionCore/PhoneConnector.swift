import Foundation

/// A service from the Marketplace that this iPhone can connect to by itself.
/// The list is generated from the Mac's Marketplace (PhoneConnectorCatalog.swift).
public struct PhoneConnector: Identifiable, Sendable, Equatable {
    public enum Category: String, CaseIterable, Sendable {
        case productivity, crm, finance, payments, design, msp, security, data, dev
    }
    public let id: String
    public let name: String
    public let about: String
    public let category: Category
    public let endpoint: URL
    let aliases: [String]
    /// False for the few services that anyone may use without an account.
    public let signsIn: Bool

    init(id: String, name: String, about: String, category: Category, endpoint: String, aliases: [String], signsIn: Bool) {
        self.id = id; self.name = name; self.about = about; self.category = category
        self.endpoint = URL(string: endpoint)!; self.aliases = aliases; self.signsIn = signsIn
    }

    /// Names that are also ordinary words, so hearing one says little.
    private static let everyday: Set<String> = ["close", "cloudflare docs", "exa", "gamma", "linear", "mercury", "monday", "monday.com", "ramp", "socket"]

    /// Services the person names in a question.
    public static func named(in question: String) -> [PhoneConnector] {
        func words(_ text: String) -> String { " " + text.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ") + " " }
        let question = words(question)
        return catalog.filter { connector in
            ([connector.name] + connector.aliases).contains { !everyday.contains($0.lowercased()) && question.contains(words($0)) }
        }
    }

    /// Money moves in these, so a change is never allowed ahead of time.
    public var handlesMoney: Bool { category == .payments || category == .finance }

    public static func at(_ endpoint: URL) -> PhoneConnector? { catalog.first { $0.endpoint == endpoint } }

    /// By name, by another word for it ("jira"), or by what it does.
    public static func search(_ text: String) -> [PhoneConnector] {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return catalog }
        return catalog.filter { connector in
            ([connector.name, connector.about] + connector.aliases).contains { $0.localizedCaseInsensitiveContains(text) }
        }
    }
}
