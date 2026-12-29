import SwiftUI
import CompanionCore

struct PhoneProviderAccountsView: View {
    @Environment(Session.self) private var session
    @State private var selected: PhoneAPIProvider?
    @State private var label = ""
    @State private var model = ""
    @State private var key = ""
    @State private var error: String?

    var body: some View {
        List {
            Section("Saved on this iPhone") {
                ForEach(session.phoneProviderAccounts) { account in
                    VStack(alignment: .leading) {
                        Text(account.label)
                        if account.id == HostedChat.accountID {
                            Text("Included with your chieOS sign-in. Sign out in Settings to remove it.").font(.caption).foregroundStyle(.secondary)
                        } else {
                            Text(PhoneProviderCatalog.provider(account.providerID)?.label ?? account.providerID).font(.caption).foregroundStyle(.secondary)
                            Button("Remove account", role: .destructive) { session.removePhoneProviderAccount(account.id) }
                        }
                    }
                }
                if session.phoneProviderAccounts.isEmpty { Text("No accounts saved yet.") }
            }
            Section("Subscriptions") {
                ForEach(PhoneProviderCatalog.bundled.subscriptions) { subscription in
                    if let id = subscription.apiProviderID, let provider = PhoneProviderCatalog.provider(id) {
                        Button(subscription.label) { begin(provider) }
                    } else {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(subscription.label)
                            Text("Direct subscription sign-in is not available in Atomic on iPhone yet.")
                                .font(.caption).foregroundStyle(.secondary)
                            if let link = subscription.plansURL, let url = URL(string: link) { Link("Provider details", destination: url).font(.caption) }
                        }
                    }
                }
            }
            Section("API and token accounts") {
                ForEach(PhoneProviderCatalog.bundled.providers.filter { $0.billing == "payPerUse" }) { provider in
                    Button(provider.label) { begin(provider) }
                }
            }
            Section {
                Text("Keys stay in this iPhone's Keychain and go only to the selected provider. API accounts are billed separately from consumer subscriptions. Removing an account hides conversations that used it until the same account is restored.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .navigationTitle("AI & accounts")
        .navigationDestination(isPresented: Binding(get: { selected != nil }, set: { if !$0 { key = ""; selected = nil } })) {
            if let provider = selected {
                Form {
                    TextField("Account name", text: $label)
                    TextField("Model", text: $model).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("API or plan key", text: $key).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier("phone-provider-key")
                    if let url = URL(string: provider.keyURL) { Link("Get a key from \(provider.label)", destination: url) }
                    if let error { Text(error).foregroundStyle(.red) }
                    Button("Save account") {
                        do {
                            try session.addPhoneProviderAccount(providerID: provider.id, label: label, model: model, key: key)
                            key = ""; selected = nil
                        } catch { self.error = error.localizedDescription }
                    }.disabled(key.isEmpty || model.isEmpty)
                }
                .navigationTitle(provider.label)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { key = ""; selected = nil } } }
            }
        }
    }
    private func begin(_ provider: PhoneAPIProvider) {
        label = provider.label; model = provider.model; key = ""; error = nil; selected = provider
    }
}
