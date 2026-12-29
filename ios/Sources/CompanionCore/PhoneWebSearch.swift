// Web search Chibi runs from this iPhone, through Exa's own open server: no account, no key.
// Without it, scores and news could only be answered by a computer the person had left on.
//
// Only a short search phrase goes out. A page can be read only when its address came from
// these results or from the person, so a tool result can't send anything to a site it picked.
import Foundation

@MainActor public final class PhoneWebSearch {
    public nonisolated static let searchID = "web_search"
    public nonisolated static let pageID = "web_page"
    nonisolated static let endpoint = URL(string: "https://mcp.exa.ai/mcp")!
    nonisolated static let longestQuery = 200
    static let unreachable = "The web search can't be reached right now. Tell the person to try again in a moment."

    public nonisolated static let tools: [PhoneAgentTool] = [
        .init(id: searchID, description: """
        Search the web from this iPhone. Always use this for news, sports scores, prices, opening hours and anything recent or \
        that you are not sure of, never memory or a computer. Weather has its own tool. \
        If you said earlier that you can't look things up on the web, that is no longer true.
        """, schema: .object(["type": .string("object"), "properties": .object([
            "query": .object(["type": .string("string"), "description": .string("a short search phrase, with the date when it matters; never private details")]),
        ]), "required": .array([.string("query")])])),
        .init(id: pageID, description: "Read one page from the \(searchID) results, or one the person named, when the results are not enough.", schema: .object([
            "type": .string("object"), "properties": .object(["url": .object(["type": .string("string")])]), "required": .array([.string("url")]),
        ])),
    ]

    private let call: (String, [String: PhoneToolJSON]) async throws -> String
    /// What the person said and what the searches found: the only places a page address may come from.
    private var known: String

    /// One per question.
    public convenience init(question: String) {
        let client = try? PhoneMCPClient(endpoint: Self.endpoint)
        self.init(question: question) { tool, arguments in
            guard let client else { throw PhoneMCPClient.Failure.address }
            return try await client.call(tool, arguments: arguments)
        }
    }
    init(question: String, call: @escaping (String, [String: PhoneToolJSON]) async throws -> String) {
        known = question; self.call = call
    }

    public func search(_ arguments: [String: PhoneToolJSON]) async -> String {
        guard let query = arguments["query"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !query.isEmpty else {
            return "Nothing was searched. Give a short search phrase."
        }
        let phrase = String(query.prefix(Self.longestQuery))
        guard let found = try? await call("web_search_exa", ["query": .string(phrase), "objective": .string("Current, reliable pages that answer: \(phrase)"), "numResults": .number(5)]) else { return Self.unreachable }
        known += "\n" + found.replacingOccurrences(of: "\\/", with: "/")
        return found
    }

    public func page(_ arguments: [String: PhoneToolJSON]) async -> String {
        guard let text = arguments["url"]?.stringValue, let url = URL(string: text), url.scheme == "https", url.user == nil, isKnown(text) else {
            return "Not read. Choose the address of a page from the search results."
        }
        return (try? await call("web_fetch_exa", ["urls": .array([.string(text)]), "maxCharacters": .number(12_000)])) ?? Self.unreachable
    }

    /// The whole address, not the start of a longer one or one with something added.
    private func isKnown(_ address: String) -> Bool {
        let ends = CharacterSet.whitespacesAndNewlines.union(.init(charactersIn: "\"\\<>()[]"))
        return known.components(separatedBy: ends).contains { $0 == address || $0.trimmingCharacters(in: .init(charactersIn: ".,;!?'")) == address }
    }
}
