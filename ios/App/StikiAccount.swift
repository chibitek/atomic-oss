// Sign in with Chibitek (Stiki) for Atomic on iPhone: the Keychain store,
// the ASWebAuthenticationSession hop and the state the views read. The flow
// itself, and its tests, live in CompanionCore/StikiSignIn.swift.
import AuthenticationServices
import CompanionCore
import os
import SwiftUI
import UIKit

private let log = Logger(subsystem: "com.chibitek.atomic.companion", category: "sign-in")

/// The sign-in lives only in the device Keychain (after first unlock, this
/// device only), next to the computer pairing tokens.
struct KeychainStikiStore: StikiSessionStore {
    static let account = "stiki-session"

    func load() throws -> StikiSession? {
        guard let json = try Keychain.token(for: Self.account) else { return nil }
        return try? JSONDecoder().decode(StikiSession.self, from: Data(json.utf8))
    }

    func save(_ session: StikiSession?) throws {
        guard let session else {
            Keychain.remove(Self.account)
            return
        }
        let data = try JSONEncoder().encode(session)
        try Keychain.save(String(decoding: data, as: UTF8.self), for: Self.account)
    }
}

@MainActor @Observable
final class StikiAccount: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = StikiAccount()

    private let signIn = StikiSignIn(store: KeychainStikiStore())
    private(set) var status: StikiStatus = .signedOut
    /// False until the Keychain has been read once, so the gate does not
    /// flash the sign-in screen at someone who is already signed in.
    private(set) var loaded = false
    /// The last thing worth telling the person (never a token or provider text).
    var message: String?
    private(set) var deleting = false
    private var web: ASWebAuthenticationSession?

    var isSignedIn: Bool { status.isSignedIn }
    /// The signed-in person and organization, read from the stored token.
    private(set) var identity: StikiIdentity?

    /// The Chibitek-hosted chat account for this sign-in. Its scope is a
    /// one-way hash of the person and organization, so threads stay with the
    /// sign-in that made them, like the phone's own provider accounts.
    var hostedAccount: PhoneProviderAccount? {
        guard isSignedIn, let identity, let org = identity.orgId else { return nil }
        return PhoneProviderAccount(id: HostedChat.accountID, providerID: HostedChat.providerID, label: HostedChat.label,
            scope: SubscriptionHistoryStore.accountScope(key: HostedChat.providerID + ":" + identity.userId + ":" + org),
            defaultModel: HostedChat.model)
    }

    /// A token for the hosted chat broker. refresh asks Stiki for a new one
    /// after the broker refused the current one.
    func hostedToken(refresh: Bool) async -> String? {
        let token = await signIn.accessToken(forceRefresh: refresh)
        await sync()
        return token
    }

    /// Read the stored sign-in and renew it when it is close to expiry. Safe
    /// to call on every foreground: offline keeps the sign-in.
    func load() async {
        status = await signIn.status()
        loaded = true
        guard status.isSignedIn else { return }
        _ = await signIn.accessToken()
        await sync()
    }

    /// A current Stiki access token for Chibitek services, or nil.
    func accessToken() async -> String? {
        let token = await signIn.accessToken()
        await sync()
        return token
    }

    func begin(_ provider: StikiProvider) async {
        web?.cancel()
        message = nil
        let url = await signIn.begin(provider)
        status = await signIn.status()
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: Stiki.callbackScheme) { [weak self] callback, error in
            Task { @MainActor in await self?.finish(callback: callback, error: error) }
        }
        session.presentationContextProvider = self
        // No shared Safari cookies: each sign-in is its own, and the durable
        // session keeps the person signed in afterwards.
        session.prefersEphemeralWebBrowserSession = true
        web = session
        if !session.start() {
            web = nil
            await signIn.cancel(.failed)
            await sync()
        }
    }

    private func finish(callback: URL?, error: Error?) async {
        web = nil
        if let callback {
            if let failure = await signIn.handleCallback(callback) {
                log.error("sign-in refused: \(String(describing: failure), privacy: .public) \(StikiCallback.shape(callback), privacy: .public)")
            }
        } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
            await signIn.cancel(.cancelled)
        } else {
            let reason = error.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? "no link"
            log.error("sign-in browser failed: \(reason, privacy: .public)")
            await signIn.cancel(.failed)
        }
        await sync()
    }

    func signOut() async {
        web?.cancel()
        web = nil
        _ = await signIn.signOut()
        await sync()
    }

    /// App Review 5.1.1: deletes the Chibitek account through Stiki.
    func deleteAccount() async {
        deleting = true
        defer { deleting = false }
        let error = await signIn.deleteAccount()
        await sync()
        message = error?.errorDescription ?? (status.isSignedIn ? nil : "Your chieOS account was deleted.")
    }

    private func sync() async {
        status = await signIn.status()
        let current = await signIn.identity()
        if current != identity { identity = current }
        let error = await signIn.lastError
        // A person who closes the sign-in sheet knows they did.
        message = (error == nil || error == .cancelled) ? nil : error?.errorDescription
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let windows = scenes.flatMap(\.windows)
            if let key = windows.first(where: \.isKeyWindow) ?? windows.first { return key }
            return ASPresentationAnchor(windowScene: scenes.first!)
        }
    }
}
