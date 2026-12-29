import AuthenticationServices
import CompanionCore
import SwiftUI

/// The Marketplace services this iPhone can connect to by itself, each with one button.
struct PhoneConnectorsView: View {
    @Environment(Session.self) private var session
    @Environment(\.webAuthenticationSession) private var browser
    @State private var query = ""
    @State private var connecting: String?
    @State private var error: String?

    var body: some View {
        let found = PhoneConnector.search(query)
        List {
            ForEach(PhoneConnector.Category.allCases, id: \.self) { category in
                let services = found.filter { $0.category == category }
                if !services.isEmpty {
                    Section { ForEach(services) { row($0) } } header: { Text(category.title) }
                }
            }
        }
        .overlay { if found.isEmpty { ContentUnavailableView.search(text: query) } }
        .searchable(text: $query, prompt: "Search services")
        .navigationTitle("Add a service")
        .alert("Couldn't connect", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(error ?? "") }
    }

    private func row(_ connector: PhoneConnector) -> some View {
        HStack(spacing: 12) {
            PhoneConnectorIcon(connector: connector)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: connector.name)
                Text(verbatim: connector.about).font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            if connecting == connector.id {
                ProgressView()
            } else if let server = session.phoneCapabilities.server(for: connector), session.phoneCapabilities.isConnected(server) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Connected")
            } else {
                Button("Connect") { connect(connector) }
                    .buttonStyle(.bordered).buttonBorderShape(.capsule)
                    .disabled(connecting != nil)
                    .accessibilityLabel("Connect \(connector.name)")
                    .accessibilityIdentifier("phone-connect-\(connector.id)")
            }
        }
    }

    private func connect(_ connector: PhoneConnector) {
        connecting = connector.id
        Task { @MainActor in
            defer { connecting = nil }
            do { try await session.phoneCapabilities.connect(connector, browser: browser.signIn) }
            catch { if !error.isCancellation { self.error = error.localizedDescription } }
        }
    }
}

struct PhoneConnectorIcon: View {
    let connector: PhoneConnector?
    var body: some View {
        Group {
            if let connector { Image("Connectors/\(connector.id)").resizable() }
            else { Image(systemName: "server.rack").foregroundStyle(.secondary) }
        }
        .frame(width: 34, height: 34)
        .accessibilityHidden(true)
    }
}

private extension PhoneConnector.Category {
    var title: LocalizedStringKey {
        switch self {
        case .productivity: "Work and notes"
        case .crm: "Customers and sales"
        case .finance: "Finance"
        case .payments: "Payments"
        case .design: "Design and media"
        case .msp: "IT services"
        case .security: "Security"
        case .data: "Search and data"
        case .dev: "Software development"
        }
    }
}
