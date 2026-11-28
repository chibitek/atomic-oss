/// Device-local appearance. A missing or invalid preference starts in Light.
public enum AppAppearance: String, CaseIterable, Sendable {
    case light, dark, system

    public static func saved(_ value: String?) -> Self {
        value.flatMap(Self.init(rawValue:)) ?? .light
    }
}
