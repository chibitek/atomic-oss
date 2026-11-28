// The Nexus memory-import offer, once per person. The computer checks the
// Chibitek sign-in first: signed out or expired shows one "sign in on your
// computer" note (sign-in happens there), and the offer follows as soon as it
// is done. Yes sends the handoff to the person's bot, which saves the result
// to Nexus; Not now closes it. It floats over the chat list and never blocks
// anything. The offer text is Nexus's, word for word.
import CompanionCore
import SwiftUI

struct NexusImportOfferView: View {
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @State private var offer: NexusImportOffer?
    @State private var dismissedSignIn = false
    @State private var busy = false

    var body: some View {
        Group {
            if let offer, !(offer.status == .signIn && dismissedSignIn) {
                card(offer)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .task { await refresh() }
        .onChange(of: scenePhase) { _, phase in
            // Back from signing in on the computer: ask again, never on a timer.
            if phase == .active { Task { await refresh() } }
        }
    }

    @ViewBuilder
    private func card(_ offer: NexusImportOffer) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            switch offer.status {
            case .signIn:
                Text(offer.reason == "expired"
                    ? "Sign in again to finish connecting Nexus."
                    : "Sign in to finish connecting Nexus.")
                    .font(.system(size: 15, weight: .semibold))
                Text("Open Atomic on your computer and sign in with Chibitek there. This will appear again when you are back.")
                    .font(.system(size: 14))
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Not now") { dismissedSignIn = true }
                    .buttonStyle(.bordered)
            case .offer:
                ForEach(Array(offer.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                    Text(LocalizedStringKey(paragraph))
                        .font(.system(size: 14))
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 8) {
                    Button { Task { await answer(offer, .import) } } label: {
                        Text(verbatim: offer.yesLabel).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    Button { Task { await answer(offer, .decline) } } label: {
                        Text(verbatim: offer.notNowLabel)
                    }
                    .buttonStyle(.bordered)
                }
                .disabled(busy)
            case .hidden:
                EmptyView()
            }
        }
        .padding(16)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
    }

    private func refresh() async {
        var next: NexusImportOffer?
        await session.perform(quietly: true) { next = try await $0.nexusImportOffer() }
        // A computer too old to know the route, or any failure: show nothing.
        offer = (next?.status == .hidden) ? nil : next
    }

    private func answer(_ offer: NexusImportOffer, _ choice: NexusImportAnswer) async {
        busy = true
        defer { busy = false }
        if choice == .import, let message = offer.message {
            // Tell the computer first, so the offer is not shown twice, then run the handoff.
            await session.perform(quietly: true) { try await $0.answerNexusImportOffer(.import) }
            if let botId = offer.botId ?? session.state.bots.first?.id {
                await session.perform(quietly: true) { _ = try await $0.send(text: message, toBot: botId) }
            }
        } else {
            await session.perform(quietly: true) { try await $0.answerNexusImportOffer(.decline) }
        }
        self.offer = nil
    }
}
