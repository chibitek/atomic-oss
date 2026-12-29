// Optional chieOS sign-in from Settings. Local phone chat stays available.
import CompanionCore
import SwiftUI

struct StikiSignInView: View {
    @Environment(StikiAccount.self) private var account
    @Environment(\.dismiss) private var dismiss

    private var busy: Bool {
        switch account.status {
        case .waiting, .finishing: true
        default: false
        }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                Spacer(minLength: 32)
                Image(systemName: "person.badge.key")
                    .font(.system(size: 52, weight: .regular))
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
                if case .signedIn(let name, let orgName, _) = account.status {
                    signedIn(name: name, orgName: orgName)
                } else {
                    signInChoices
                }
                Spacer(minLength: 16)
            }
            .padding(.horizontal, 28)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("stiki-signin")
        .onChange(of: account.isSignedIn) { _, signedIn in
            if signedIn { dismiss() }
        }
    }

    @ViewBuilder private func signedIn(name: String, orgName: String?) -> some View {
        VStack(spacing: 8) {
            Text("You're signed in")
                .font(.title.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text([name, orgName ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        Button("Done") { dismiss() }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("stiki-signin-done")
    }

    @ViewBuilder private var signInChoices: some View {
        VStack(spacing: 8) {
            Text("Sign in to chieOS")
                .font(.title.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text("Sign in to use your organization’s chieOS services. You can use This iPhone without signing in.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        VStack(spacing: 12) {
            ForEach(StikiProvider.allCases, id: \.self) { provider in
                StikiProviderButton(provider: provider, disabled: busy) {
                    Task { await account.begin(provider) }
                }
            }
        }
        if busy {
            ProgressView(account.status == .finishing ? "Finishing sign-in" : "Waiting for sign-in")
                .accessibilityIdentifier("stiki-signin-progress")
        }
        if let message = account.message {
            Text(message)
                .font(.callout)
                .foregroundStyle(.orange)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("stiki-signin-message")
        }
        Button("Continue without signing in") { dismiss() }
            .buttonStyle(.borderless)
            .padding(.top, 8)
            .accessibilityIdentifier("stiki-continue-without-signin")
    }
}

/// One shape and size for every provider, so Sign in with Apple is offered
/// on equal terms (App Review 4.8), and first.
private struct StikiProviderButton: View {
    let provider: StikiProvider
    let disabled: Bool
    let action: () -> Void
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if provider == .apple {
                    Image(systemName: "apple.logo").font(.system(size: 18, weight: .medium))
                }
                Text(provider.label).font(.system(size: 17, weight: .semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(provider == .apple ? (colorScheme == .dark ? Color.black : Color.white) : Color.primary)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(provider == .apple ? (colorScheme == .dark ? Color.white : Color.black) : Color(uiColor: .secondarySystemBackground))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color.primary.opacity(provider == .apple ? 0 : 0.2), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.5 : 1)
        .accessibilityIdentifier("stiki-signin-\(provider.rawValue)")
    }
}

/// Settings → Chibitek account.
struct StikiAccountSection: View {
    @Environment(StikiAccount.self) private var account
    @State private var confirmingDelete = false
    @State private var confirmingSignOut = false

    var body: some View {
        Section {
            switch account.status {
            case .signedIn(let name, let orgName, let provider):
                LabeledContent("Signed in as", value: name.isEmpty ? "chieOS account" : name)
                if let orgName { LabeledContent("Organization", value: orgName) }
                LabeledContent("Sign-in", value: provider.label.replacingOccurrences(of: "Sign in with ", with: ""))
                Button("Sign out") { confirmingSignOut = true }
                    .accessibilityIdentifier("stiki-sign-out")
                Button("Delete account", role: .destructive) { confirmingDelete = true }
                    .disabled(account.deleting)
                    .accessibilityIdentifier("stiki-delete-account")
            default:
                Text("Sign-in is optional. This iPhone works without a chieOS account.")
                    .foregroundStyle(.secondary)
                NavigationLink("Sign in to chieOS") { StikiSignInView() }
                    .accessibilityIdentifier("stiki-signin-optional")
            }
            if let message = account.message {
                Text(message).font(.footnote).foregroundStyle(.secondary)
            }
        } header: {
            Text("chieOS account")
        }
        .confirmationDialog("Sign out of chieOS on this iPhone?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await account.signOut() } }
        } message: {
            Text("Organization services will need sign-in again. Local chat and computers you paired keep working.")
        }
        .confirmationDialog("Delete your chieOS account?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete account", role: .destructive) { Task { await account.deleteAccount() } }
        } message: {
            Text("This permanently deletes your chieOS account and ends your access to every chieOS app for your organization. It can't be undone. Your organization's Administrator can invite you again later.")
        }
    }
}
