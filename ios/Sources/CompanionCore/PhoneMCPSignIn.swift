import Foundation

/// Keeps a phone MCP browser sign-in working when its access token expires.
///
/// Before: the phone refreshed only when its own clock said the token was
/// about to expire. A token the server rejected early (or one saved without
/// `expires_in`) was sent again on every turn, and a refresh token the server
/// had already revoked stayed in the Keychain, so each turn failed the same
/// way. Now a refused token is renewed once and the call retried; when the
/// renewal itself is refused, the dead sign-in is dropped so the person sees
/// one "Sign in again" state instead of a repeating error.
public enum PhoneMCPSignIn {
    /// What `withToken` did to the saved sign-in. `save` receives the new
    /// grant, or nil when the sign-in is dead and must be removed.
    public typealias Save = (PhoneMCPOAuth.Grant?) throws -> Void
    public typealias Refresh = (PhoneMCPOAuth.Grant) async throws -> PhoneMCPOAuth.Grant

    /// Runs `operation` with the current bearer.
    /// - No browser sign-in: the pasted token (or none) is used as-is.
    /// - Token near expiry, or refused with 401/403: renewed once with the
    ///   refresh token, saved, and the operation retried once.
    /// - Renewal refused (or no refresh token), or the renewed token is
    ///   refused too: the sign-in is removed (`save(nil)`) and
    ///   `PhoneMCPClient.Failure.authentication` is thrown.
    /// - Renewal fails for another reason (offline, timeout): the sign-in is
    ///   kept and that error is thrown, so a network blip never signs anyone out.
    public static func withToken<T>(
        grant: PhoneMCPOAuth.Grant?,
        pastedToken: String?,
        now: Date = Date(),
        refresh: Refresh,
        save: Save,
        operation: (String?) async throws -> T
    ) async throws -> T {
        guard var current = grant else { return try await operation(pastedToken) }
        var renewed = false
        if current.expired(at: now) {
            current = try await renew(current, refresh: refresh, save: save)
            renewed = true
        }
        do {
            return try await operation(current.accessToken)
        } catch PhoneMCPClient.Failure.authentication {
            guard !renewed else { try? save(nil); throw PhoneMCPClient.Failure.authentication }
            current = try await renew(current, refresh: refresh, save: save)
        }
        do {
            return try await operation(current.accessToken)
        } catch PhoneMCPClient.Failure.authentication {
            try? save(nil)
            throw PhoneMCPClient.Failure.authentication
        }
    }

    /// Runs `operation` with the person's Chibitek sign-in, renewed once when the server refuses it.
    /// Nothing is saved or removed here: the sign-in belongs to the app, not to the server.
    public static func withChibitek<T>(
        token: (_ refresh: Bool) async -> String?,
        operation: (String?) async throws -> T
    ) async throws -> T {
        guard let current = await token(false) else { throw PhoneMCPClient.Failure.authentication }
        do { return try await operation(current) }
        catch PhoneMCPClient.Failure.authentication {
            guard let renewed = await token(true), renewed != current else { throw PhoneMCPClient.Failure.authentication }
            return try await operation(renewed)
        }
    }

    private static func renew(_ grant: PhoneMCPOAuth.Grant, refresh: Refresh, save: Save) async throws -> PhoneMCPOAuth.Grant {
        guard grant.refreshToken?.isEmpty == false else {
            try? save(nil)
            throw PhoneMCPClient.Failure.authentication
        }
        let fresh: PhoneMCPOAuth.Grant
        do { fresh = try await refresh(grant) }
        catch PhoneMCPClient.Failure.authentication {
            try? save(nil)
            throw PhoneMCPClient.Failure.authentication
        } catch PhoneMCPOAuth.Failure.token {
            // The token endpoint answered 2xx without a usable bearer: the
            // grant cannot be renewed, same as a refusal.
            try? save(nil)
            throw PhoneMCPClient.Failure.authentication
        }
        try save(fresh)
        return fresh
    }
}
