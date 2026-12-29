import Foundation

/// Where a "This iPhone" thread's replies are actually produced. The phone
/// workspace never touches a paired computer, but a cloud provider is not
/// "on this iPhone" either: the prompt leaves the device. Every label that
/// describes a phone thread reads from here so the app stays honest.
public enum PhoneRunLocation: Equatable, Sendable {
    /// Apple Intelligence or a downloaded model; nothing leaves the phone.
    case onDevice
    /// A provider account the person added on this phone. The phone sends
    /// the chat over the internet; no computer is involved.
    case providerCloud(label: String)

    public init(_ selection: ModelSelection?) {
        guard let id = selection?.instanceId, id != "on-device" else {
            self = .onDevice
            return
        }
        self = .providerCloud(label: PhoneProviderCatalog.provider(id)?.label
            ?? PhoneProviderCatalog.bundled.subscriptions.first { $0.id == id }?.label ?? id)
    }

    /// Short line for menus and bot descriptions.
    public var summary: String {
        switch self {
        case .onDevice: "Runs on this iPhone"
        case let .providerCloud(label): "Runs in the cloud (\(label)), sent from this iPhone"
        }
    }

    /// One or two sentences on what that means for the person.
    public var detail: String {
        switch self {
        case .onDevice:
            "Replies are made on this iPhone. Nothing is sent to a computer or a cloud service."
        case let .providerCloud(label):
            "This iPhone sends the chat over the internet to \(label). No paired computer is used, and this chat cannot run tools or files on a computer."
        }
    }
}
