import Foundation

/// Decodes the build-time projection of src/lib/release-notes.json.
/// The notes version is the desktop release, not the iOS version/build.
public struct AppReleaseNotes: Codable, Equatable, Sendable {
    public let version: String
    public let added: [String]?
    public let improved: [String]?
    /// Newer canonical notes use "changed" where older ones used "improved".
    public let changed: [String]?
    public let fixed: [String]?

    public var isEmpty: Bool {
        [added, improved, changed, fixed].compactMap { $0 }.flatMap { $0 }
            .allSatisfy { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

public enum WhatsNewPolicy {
    public static let seenKey = "atomic.whatsNew.lastSeen"

    /// A build-only TestFlight update counts even if MARKETING_VERSION is unchanged.
    public static func installedVersion(version: String, build: String) -> String {
        "\(version) (\(build))"
    }

    public static func shouldPresent(current: String, lastSeen: String?, hasUsedApp: Bool) -> Bool {
        hasUsedApp && lastSeen != current
    }
}
