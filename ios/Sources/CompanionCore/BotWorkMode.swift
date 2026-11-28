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
        .init(id: "full", label: "God Mode", symbol: "bolt.fill")
    ]
    public static func label(_ mode: String?) -> String {
        all.first { $0.id == mode }?.label ?? (mode == "auto" ? "Auto permissions" : mode == "custom" ? "Custom" : "Mode unavailable")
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

    public static func message(for error: Error) -> String {
        if case let APIError.status(code, _) = error {
            switch code {
            case 401: return "Pair this iPhone with the computer again to use mode controls."
            case 403: return "Mode controls require an Administrator pairing with the desktop app. Check this device's access on the computer."
            case 404: return "Mode controls were not found. Update Atomic on the computer, then reopen this chat."
            default: return "The computer couldn't load mode controls (HTTP \(code)). Try again."
            }
        }
        if error is DecodingError {
            return "The computer sent an unreadable mode response. Update Atomic on both devices and try again."
        }
        if case APIError.transport(let detail) = error,
           detail == "The computer sent something this app couldn't read." {
            return "The computer sent an unreadable mode response. Update Atomic on both devices and try again."
        }
        return "Couldn't reach mode controls. Check the connection and try again."
    }
}
