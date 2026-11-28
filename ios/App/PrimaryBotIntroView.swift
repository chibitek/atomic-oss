// The one-time intro to Primary Bot (server/primary-bot.ts on the desktop):
// Chibi is the Primary Bot, so there is nothing to choose. Shown once on
// this phone, over the chat list. Its settings live on the Mac (Settings >
// General > Primary Bot), so the phone only says where they are.
import SwiftUI

enum PrimaryBotIntro {
    /// The same name the desktop uses for its own once-per-install flag.
    static let seenKey = "atomic.primaryBot.introSeen"
}

struct PrimaryBotIntroView: View {
    let onDone: () -> Void
    @AccessibilityFocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 14) {
            ZStack(alignment: .bottomTrailing) {
                Image("ChibiOrchestrator")
                    .resizable()
                    .scaledToFill()
                    .frame(width: 64, height: 64)
                    .clipShape(Circle())
                    .accessibilityHidden(true)
                Image(systemName: "star.fill")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 24, height: 24)
                    .background(Color.accentColor, in: Circle())
                    .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2))
                    .offset(x: 2, y: 2)
                    .accessibilityHidden(true)
            }
            VStack(spacing: 6) {
                Text("Chibi is your Primary Bot")
                    .font(.system(size: 17, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($focused)
                Text("It works proactively: it handles everyday tasks, unblocks your team, and checks in only when it needs you.")
                    .font(.system(size: 14))
                    .foregroundStyle(Color.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text("Change how often it checks in Atomic on your Mac: Settings > General.")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button(action: onDone) {
                Text("Got it")
                    .font(.system(size: 15, weight: .semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .keyboardShortcut(.defaultAction)
            .accessibilityIdentifier("primary-bot-intro-got-it")
        }
        .padding(20)
        .frame(maxWidth: CompanionLayout.chatWidth)
        .glassSheet(cornerRadius: 24)
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("primary-bot-intro")
        .onAppear { focused = true }
    }
}
