// The pay-per-use notice: every subscription that could serve a turn is
// resting, so Atomic has moved onto pay-per-use API keys. It is the only
// thing the app says about engines and billing, once per episode on this
// phone (`CompanionState.payPerUseNotice`), with the desktop's three
// choices: Keep going (the default, only closes it), Use local models
// (free) and Pause until a subscription is back.
import CompanionCore
import SwiftUI

struct PayPerUseNoticeView: View {
    let episode: PayPerUseEpisode
    @Environment(Session.self) private var session
    @Environment(\.locale) private var locale
    @State private var busy: Session.PayPerUseChoice?
    @State private var failure: String?
    @AccessibilityFocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "key.horizontal")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 28, height: 28)
                    .background(Color.accentColor.opacity(0.15), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Using pay-per-use keys")
                        .font(.system(size: 15, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityFocused($focused)
                    Text(verbatim: bodyText)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let failure {
                Text("That did not work: \(failure)")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 8) {
                Button {
                    session.dismissPayPerUseNotice()
                } label: {
                    Text("Keep going")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("pay-per-use-keep-going")
                HStack(spacing: 8) {
                    choice(.localModels, title: String(localized: "Use local models (free)"))
                        .accessibilityIdentifier("pay-per-use-local")
                    choice(.pause, title: pauseTitle)
                        .accessibilityIdentifier("pay-per-use-pause")
                }
            }
            .disabled(busy != nil)
        }
        .padding(16)
        .frame(maxWidth: CompanionLayout.chatWidth)
        .glassSheet(cornerRadius: 24)
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pay-per-use-notice")
        .onAppear { focused = true }
    }

    private func choice(_ choice: Session.PayPerUseChoice, title: String) -> some View {
        Button {
            Task {
                busy = choice
                failure = await session.choosePayPerUse(choice)
                busy = nil
            }
        } label: {
            HStack(spacing: 6) {
                if busy == choice { ProgressView().controlSize(.small) }
                Text(verbatim: title)
                    .font(.system(size: 14, weight: .medium))
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
    }

    private var bodyText: String {
        let lead = String(localized: "All your subscriptions have hit their limits. Atomic is now using your pay-per-use API keys, which cost per request.")
        guard let back = episode.resumesDate else { return lead }
        let when = phrase(PayPerUseWhen(back, locale: locale), bare: false)
        if let label = episode.resumesLabel, !label.isEmpty {
            return "\(lead) \(String(localized: "\(label) is back \(when)."))"
        }
        return "\(lead) \(String(localized: "A subscription is back \(when)."))"
    }

    private var pauseTitle: String {
        guard let back = episode.resumesDate else { return String(localized: "Pause for now") }
        return String(localized: "Pause until \(phrase(PayPerUseWhen(back, locale: locale), bare: true))")
    }

    /// "at 9:00 AM" (bare after "until": "9:00 AM"), "tomorrow at 9:00 AM",
    /// "Thursday at 9:00 AM", "Oct 12 at 9:00 AM".
    private func phrase(_ when: PayPerUseWhen, bare: Bool) -> String {
        switch when {
        case let .today(time): bare ? time : String(localized: "at \(time)")
        case let .tomorrow(time): String(localized: "tomorrow at \(time)")
        case let .weekday(day, time): String(localized: "\(day) at \(time)")
        case let .date(date, time): String(localized: "\(date) at \(time)")
        }
    }
}
