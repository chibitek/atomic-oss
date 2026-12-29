import Foundation
import Combine

public struct BotWorkModeConfirmation: Codable, Sendable {
    public let nonce: String
    public let botId: String
    public let mode: String
    public let expiresAt: Double
}
public struct BotWorkModeStatus: Codable, Sendable {
    public let current: String
    public let available: [String]
    public let confirmation: BotWorkModeConfirmation?
}
public struct WorkModeSettings: Codable, Sendable {
    public let allowed: [String]
}
public struct BotWorkModeOption: Identifiable, Sendable {
    public let id: String
    public let label: String
    public let symbol: String
    public static let all: [Self] = [
        .init(id: "plan", label: "Plan", symbol: "list.bullet.clipboard"),
        .init(id: "ask", label: "Ask", symbol: "hand.raised"),
        .init(id: "edits", label: "Auto edits", symbol: "pencil"),
        .init(id: "full", label: "Full access", symbol: "checkmark.shield")
    ]
    public static func label(_ mode: String?) -> String {
        all.first { $0.id == mode }?.label ?? (mode == "auto" ? "Auto permissions" : mode == "custom" ? "Custom" : "Mode unavailable")
    }
    public static func isFullAccess(workMode: String?, approvalMode: String?, phoneWorkspace: Bool = false) -> Bool {
        SessionGodMode.isOn(workMode: workMode, approvalMode: approvalMode, phoneWorkspace: phoneWorkspace)
    }
}

/// GOD MODE for one conversation, as the server runs it for that thread.
///
/// workMode is the server's effective mode for the bot: "full" when the
/// thread's own level is GOD MODE or when workspace GOD MODE actually covers
/// this bot. The workspace switch alone (Settings > GOD MODE) never decides
/// this: a bot with its own paired mode selection, or one in Plan, is not
/// covered. When the server is too old to send workMode, fall back to the
/// thread's own approval level, never to the workspace flag.
public enum SessionGodMode {
    public static func isOn(workMode: String?, approvalMode: String?, phoneWorkspace: Bool = false) -> Bool {
        if phoneWorkspace { return false }
        if let workMode { return workMode == "full" }
        return approvalMode == "full"
    }

    /// The words shown beside the model in the composer chip.
    public static func label(isOn: Bool) -> String {
        isOn ? "GOD MODE: On" : "GOD MODE: Off"
    }
}

/// A cancelled or superseded status request must never replace a newer chat's state.
@MainActor
public final class BotWorkModeState: ObservableObject {
    @Published public private(set) var status: BotWorkModeStatus?
    @Published public private(set) var error: String?
    private var generation = 0

    public init() {}

    public func reset() {
        generation += 1
        status = nil
        error = nil
    }

    public func accept(_ status: BotWorkModeStatus) {
        reset()
        self.status = status
    }

    public func refresh(fetch: () async throws -> BotWorkModeStatus) async {
        reset()
        let request = generation
        do {
            let result = try await fetch()
            guard !Task.isCancelled, request == generation else { return }
            status = result
        } catch {
            guard !Task.isCancelled, request == generation,
                  !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return }
            self.error = Self.message(for: error)
        }
    }

    /// One short line, one action: a menu row truncates anything longer.
    public static func message(for error: Error) -> String {
        if case let APIError.status(code, _) = error {
            switch code {
            case 401: return "Pair this iPhone again to change modes."
            case 403: return "Pair from the desktop app to change modes."
            case 404: return "Update Atomic on the computer."
            default: return "Couldn't load modes. Reopen this chat."
            }
        }
        if error is DecodingError { return "Update Atomic on both devices." }
        if case APIError.transport(let detail) = error,
           detail == "The computer sent something this app couldn't read." {
            return "Update Atomic on both devices."
        }
        return "Can't reach the computer. Check the connection."
    }
}
