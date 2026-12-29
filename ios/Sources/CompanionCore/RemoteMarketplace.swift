import Foundation

public struct RemoteMarketplace: Decodable, Sendable {
    public struct Entry: Decodable, Identifiable, Sendable {
        public let id: String
        public let name: String
        public let description: String
        public let aliases: [String]
        public let added: Bool?
        public func matches(_ query: String) -> Bool {
            query.isEmpty || ([name, description] + aliases).contains { $0.localizedCaseInsensitiveContains(query) }
        }
    }
    public struct Server: Decodable, Identifiable, Sendable {
        public let name: String
        public let enabled: Bool
        public var id: String { name }
    }
    public let featured: [Entry]
    public let claude: [Entry]
    public let claudeEnabled: Bool
    public let servers: [Server]
}

public enum RemoteMarketplaceAction: Sendable {
    case load
    case claude(enabled: Bool)
    case server(name: String, enabled: Bool)
    case add(featuredID: String)
}

public struct MarketplaceDestination: Identifiable, Equatable, Sendable {
    public let query: String
    public var id: String { query }
    public init(query: String = "") { self.query = query }
}
