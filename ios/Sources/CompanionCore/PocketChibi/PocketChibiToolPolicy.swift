// Open-source edition: Mochii and Nexus Pocket Chibi tool policies are part of
// chieOS (https://chieos.com) and are not included in the OSS build.
import Foundation

public enum PocketChibiToolPolicy {
    public static func acceptsChibitekSignIn(_ endpoint: URL) -> Bool { false }
    public static func allows(endpoint: URL, tool: String) -> Bool { false }
    public static func changes(endpoint: URL, tool: String) -> Bool { false }
    public static func allowedChangeArguments(endpoint: URL, tool: String) -> Set<String>? { nil }
}
