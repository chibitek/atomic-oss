// Keeping the Dynamic Island in step with the bots.
//
// One Live Activity per bot that is doing something — needs you, or working
// — started, updated and ended from the same `updates` the pill reads. The
// stream is foreground-only and there is no push path yet, so the island is
// exact while the app is alive and goes quiet with it; iOS keeps the last
// state on screen for a while, then the activity is ended on the next
// launch if the bot has moved on.
import ActivityKit
import Foundation
import Observation
import CompanionCore

@MainActor
final class LiveActivityCoordinator {
    private var debounceTask: Task<Void, Never>?
    private var lastSent: [String: BotActivityAttributes.ContentState] = [:]
    /// When each bot's current kind began, so an update does not reset the clock.
    private var since: [String: (kind: String, at: Date)] = [:]

    func attach(to session: Session) {
        // Answer from the island: the intent runs in this process.
        AnswerApprovalIntent.handler = { [weak self, weak session] threadId, requestId, choice, isPermission in
            await self?.answer(session: session, threadId: threadId, requestId: requestId, choice: choice, isPermission: isPermission)
        }
        observe(session)
    }

    /// `Session` moved from a `@Published` Combine publisher to `@Observable`,
    /// which only offers `withObservationTracking`'s one-shot callback — so
    /// watching `state` continuously means re-arming from inside it. The
    /// 400ms debounce that used to be `.debounce(for:scheduler:)` is a
    /// cancel-and-reschedule Task, which is exactly what that operator does
    /// under the hood.
    private func observe(_ session: Session) {
        withObservationTracking {
            _ = session.state
        } onChange: { [weak self, weak session] in
            Task { @MainActor [weak self, weak session] in
                guard let self, let session else { return }
                self.debounceTask?.cancel()
                self.debounceTask = Task { [weak self, weak session] in
                    try? await Task.sleep(for: .milliseconds(400))
                    guard !Task.isCancelled, let self, let session else { return }
                    self.sync(session.state)
                }
                self.observe(session)
            }
        }
    }

    private func answer(session: Session?, threadId: String, requestId: String, choice: String, isPermission: Bool) async {
        let fromIsland = Activity<BotActivityAttributes>.activities.contains(where: {
            $0.content.state.canAnswer(threadId: threadId, requestId: requestId, choice: choice, isPermission: isPermission)
        })
        // A Home Screen widget button carries the same exact target. It is
        // checked against the app's live state, never the widget's possibly
        // stale snapshot, so a button can only answer a request still open.
        let fromWidget = await Self.liveStateCanAnswer(session: session, threadId: threadId, requestId: requestId,
                                                       choice: choice, isPermission: isPermission, waitIfConnecting: !fromIsland)
        guard fromIsland || fromWidget else {
            session?.actionError = "This request has changed. Open the chat to review it."
            return
        }
        await session?.answer(threadId: threadId, requestId: requestId, choice: choice, isPermission: isPermission)
    }

    /// On a cold launch from a widget tap the stream may still be hydrating;
    /// give it a few seconds to show the request before refusing.
    private static func liveStateCanAnswer(session: Session?, threadId: String, requestId: String,
                                           choice: String, isPermission: Bool, waitIfConnecting: Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(waitIfConnecting ? 6 : 0)
        repeat {
            if let session, session.connection != nil,
               session.state.homeWidgetSnapshot(paired: true).canAnswer(
                   threadId: threadId, requestId: requestId, choice: choice, isPermission: isPermission) {
                return true
            }
            guard Date() < deadline else { return false }
            try? await Task.sleep(for: .milliseconds(300))
        } while true
    }

    private func sync(_ state: CompanionState) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let wanted = state.updates.filter { $0.kind != .toReview }
        var wantedIds = Set<String>()

        for update in wanted {
            guard case let .bot(bot) = update.chat else { continue }
            wantedIds.insert(bot.id)
            let face = MausState.forBot(bot, last: state.visibleTranscript(forThread: bot.threadId).last)
            let kind = update.kind == .needsYou ? "needsYou" : "working"
            if since[bot.id]?.kind != kind { since[bot.id] = (kind, Date()) }
            let content = BotActivityAttributes.ContentState(
                face: face.rawValue,
                kind: update.kind == .needsYou ? "needsYou" : "working",
                headline: update.kind == .needsYou ? "\(bot.name) needs you" : "\(bot.name) is working",
                line: update.line.isEmpty ? (update.card?.title ?? "") : update.line,
                threadId: update.chat.threadId,
                card: update.card,
                since: since[bot.id]?.at ?? Date()
            )
            if lastSent[bot.id] == content { continue }
            defer { lastSent[bot.id] = content }

            // A bot stopping for you is worth an alert: the island pops open
            // on its own and the lock screen lights up. Working is not.
            let alert: AlertConfiguration? = update.kind == .needsYou
                ? AlertConfiguration(
                    title: LocalizedStringResource(stringLiteral: content.headline),
                    body: LocalizedStringResource(stringLiteral: content.line),
                    sound: .default
                )
                : nil
            if let activity = Activity<BotActivityAttributes>.activities.first(where: { $0.attributes.botId == bot.id }) {
                let newAsk = update.kind == .needsYou && (
                    lastSent[bot.id]?.threadId != content.threadId || lastSent[bot.id]?.requestId != content.requestId
                )
                Task { await activity.update(.init(state: content, staleDate: nil), alertConfiguration: newAsk ? alert : nil) }
            } else {
                let attributes = BotActivityAttributes(botId: bot.id, threadId: bot.threadId, name: bot.name, color: bot.color)
                _ = try? Activity.request(attributes: attributes, content: .init(state: content, staleDate: nil), pushType: nil)
                // a fresh activity cannot alert on request; one immediate alerting update does it
                if let alert, let activity = Activity<BotActivityAttributes>.activities.first(where: { $0.attributes.botId == bot.id }) {
                    Task { await activity.update(.init(state: content, staleDate: nil), alertConfiguration: alert) }
                }
            }
        }

        // bots that went quiet: let the island go
        for activity in Activity<BotActivityAttributes>.activities where !wantedIds.contains(activity.attributes.botId) {
            lastSent.removeValue(forKey: activity.attributes.botId)
            since.removeValue(forKey: activity.attributes.botId)
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
