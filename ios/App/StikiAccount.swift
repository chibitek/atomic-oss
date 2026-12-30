// Open-source edition: signed-out stub (chieOS sign-in is removed from OSS).
import Foundation
import Observation

@Observable
final class StikiAccount {
    static let shared = StikiAccount()
    struct HostedAccount: Equatable {
        let scope: String
    }
    var isSignedIn: Bool { false }
    var hostedAccount: HostedAccount? { nil }
    func hostedToken(refresh: Bool = false) async -> String? { nil }
    func signOut() {}
}
