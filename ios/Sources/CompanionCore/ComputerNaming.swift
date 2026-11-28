import Foundation

/// What a saved computer is called on the Computers screen.
public struct ComputerDisplayName: Equatable, Sendable {
    public let title: String
    /// The owner-derived name the computer reports ("Ada's computer"), when
    /// it adds something the title does not already say.
    public let subtitle: String?

    public init(title: String, subtitle: String?) {
        self.title = title
        self.subtitle = subtitle
    }
}

public enum ComputerNaming {
    static let maxLength = 80

    /// Printable, trimmed and bounded, or nil when nothing is left.
    public static func cleaned(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let printable = raw.filter {
            (!$0.isASCII && !$0.isNewline) || $0.asciiValue.map { $0 >= 32 && $0 != 127 } == true
        }.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !printable.isEmpty else { return nil }
        return String(printable.prefix(maxLength))
    }

    /// Titles for every saved computer. The owner-derived `name` is the same
    /// for every computer one person owns, so the machine's own name leads
    /// and a remaining tie is broken with the computer's network name.
    public static func displayNames(for connections: [Connection]) -> [String: ComputerDisplayName] {
        let titles = Dictionary(uniqueKeysWithValues: connections.map { ($0.id, $0.displayTitle) })
        var counts: [String: Int] = [:]
        for title in titles.values { counts[title.lowercased(), default: 0] += 1 }

        var result: [String: ComputerDisplayName] = [:]
        for connection in connections {
            var title = titles[connection.id] ?? connection.name
            if counts[title.lowercased(), default: 0] > 1,
               connection.customName == nil,
               let label = connection.machineLabel,
               label.lowercased() != title.lowercased() {
                title = "\(title) (\(label))"
            }
            let owner = cleaned(connection.name)
            let subtitle = owner.flatMap { $0.lowercased() == title.lowercased() ? nil : $0 }
            result[connection.id] = ComputerDisplayName(title: title, subtitle: subtitle)
        }
        return result
    }

    /// SF Symbol for a device, guessed from its name since computers do not
    /// report their form factor.
    /// ponytail: name keywords only; switch to a reported device type if the
    /// desktop ever sends one.
    public static func symbol(for name: String) -> String {
        let n = name.lowercased()
        func has(_ words: [String]) -> Bool { words.contains { n.contains($0) } }
        if has(["iphone"]) { return "iphone" }
        if has(["ipad"]) { return "ipad" }
        if has(["server", "plex", "nas", "spark"]) { return "server.rack" }
        if has(["laptop", "macbook", "book", " m5", " m4", " m3", " m2", " m1"]) { return "laptopcomputer" }
        return "desktopcomputer"
    }

    /// Up to two initials: the first letters of the first and last words.
    public static func initials(_ name: String) -> String {
        let words = name.split(whereSeparator: \.isWhitespace)
        guard let first = words.first?.first else { return "" }
        guard words.count > 1, let last = words.last?.first else { return String(first).uppercased() }
        return (String(first) + String(last)).uppercased()
    }
}

extension Connection {
    /// The machine's network name: what the computer reports, else the
    /// MagicDNS label of a saved tailnet route. Bonjour names are hashed and
    /// LAN addresses change, so neither identifies a machine to a person.
    public var machineLabel: String? {
        if let reported = ComputerNaming.cleaned(tailnetHostName) { return reported }
        let routeHosts = ((endpoints ?? []) + [activeEndpoint].compactMap { $0 })
            .filter { $0.kind == .tailnet }
            .map(\.host)
        let legacyHosts = ([host] + (hosts ?? []))
            .filter { CompanionEndpoint.inferredDirectKind($0) == .tailnet }
        for candidate in routeHosts + legacyHosts {
            if let label = candidate.split(separator: ".").first.map(String.init),
               let cleaned = ComputerNaming.cleaned(label) {
                return cleaned
            }
        }
        return nil
    }

    public var displayTitle: String {
        ComputerNaming.cleaned(customName)
            ?? ComputerNaming.cleaned(workspaceName)
            ?? ComputerNaming.cleaned(computerName)
            ?? machineLabel
            ?? name
    }
}
