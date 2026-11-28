// Home Screen widgets: what is waiting on you, and which bots are running.
//
// One extension, every surface: the same widget shows on a regular iPhone's
// Home Screen, a foldable's cover and inner displays, Today View, StandBy and
// CarPlay. Nothing here asks what device it is on — layout follows the
// widget family, the rendering mode, and whether the system draws our
// background. Data is the app's App Group snapshot; there are no network
// calls in this process.
import AppIntents
import SwiftUI
import WidgetKit
import CompanionCore

// MARK: - Timeline

struct HomeWidgetEntry: TimelineEntry {
    let date: Date
    let snapshot: HomeWidgetSnapshot
}

struct HomeWidgetProvider: TimelineProvider {
    func placeholder(in context: Context) -> HomeWidgetEntry {
        HomeWidgetEntry(date: .now, snapshot: .unpaired)
    }

    func getSnapshot(in context: Context, completion: @escaping (HomeWidgetEntry) -> Void) {
        completion(HomeWidgetEntry(date: .now, snapshot: HomeWidgetStore.read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<HomeWidgetEntry>) -> Void) {
        // The app reloads us on every change; the refresh is only a backstop
        // so the "updated" time stays honest.
        let entry = HomeWidgetEntry(date: .now, snapshot: HomeWidgetStore.read())
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60))))
    }
}

enum HomeWidgetFamilies {
    static var all: [WidgetFamily] {
        var list: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]
        if #available(iOS 27.0, *) {
            list.append(.systemExtraLargePortrait)
        }
        return list
    }

    static func size(_ family: WidgetFamily) -> HomeWidgetSize {
        switch family {
        case .systemSmall: return .small
        case .systemMedium: return .medium
        case .systemLarge: return .large
        default:
            if #available(iOS 27.0, *), family == .systemExtraLargePortrait { return .extraLargePortrait }
            return .unsupported
        }
    }
}

// MARK: - Widgets

struct ApprovalsHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: HomeWidgetSnapshot.approvalsKind, provider: HomeWidgetProvider()) { entry in
            ApprovalsWidgetView(snapshot: entry.snapshot)
                .containerBackground(for: .widget) { WidgetBackdrop() }
        }
        .configurationDisplayName("Approvals")
        .description("Requests from your bots that are waiting on you.")
        .supportedFamilies(HomeWidgetFamilies.all)
    }
}

struct BotsHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: HomeWidgetSnapshot.botsKind, provider: HomeWidgetProvider()) { entry in
            BotsWidgetView(snapshot: entry.snapshot)
                .containerBackground(for: .widget) { WidgetBackdrop() }
        }
        .configurationDisplayName("Bots")
        .description("Which bots are working, waiting on you, or idle.")
        .supportedFamilies(HomeWidgetFamilies.all)
    }
}

private struct WidgetBackdrop: View {
    var body: some View {
        LinearGradient(colors: [Color(hex: "#15121F"), Color(hex: "#0B0A10")], startPoint: .top, endPoint: .bottom)
    }
}

// MARK: - Approvals

struct ApprovalsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode
    @Environment(\.showsWidgetContainerBackground) private var showsBackground
    let snapshot: HomeWidgetSnapshot
    /// Snapshot rendering only; on a Home Screen the family decides.
    var sizeOverride: HomeWidgetSize? = nil

    private var layout: HomeWidgetLayout { .approvals(sizeOverride ?? HomeWidgetFamilies.size(family)) }

    var body: some View {
        Group {
            if !snapshot.hasWorkspace {
                NotPairedView(compact: layout.style == .count)
            } else {
                switch layout.style {
                case .count:
                    BigCount(value: snapshot.pendingCount, label: snapshot.pendingCount == 1 ? "approval waiting" : "approvals waiting",
                             symbol: "hand.raised.fill", stamp: snapshot.generatedAt, prominent: !showsBackground)
                        .widgetURL(snapshot.approvals.count == 1
                                   ? HomeWidgetLink.url(botId: snapshot.approvals[0].botId, threadId: snapshot.approvals[0].threadId)
                                   : HomeWidgetLink.url())
                case .row, .modules, .dashboard:
                    VStack(alignment: .leading, spacing: layout.style == .row ? 6 : 10) {
                        Header(title: "Approvals", count: snapshot.pendingCount, symbol: "hand.raised.fill", stamp: snapshot.generatedAt)
                        if snapshot.approvals.isEmpty {
                            EmptyLine(text: "Nothing waiting on you.")
                        } else {
                            let shown = Array(snapshot.approvals.prefix(layout.maxApprovalRows))
                            ForEach(shown) { approval in
                                ApprovalRow(approval: approval, showsButtons: layout.showsButtons,
                                            fullColor: renderingMode == .fullColor, roomy: layout.style != .row)
                            }
                            MoreLine(count: HomeWidgetLayout.overflow(total: snapshot.approvals.count, shown: shown.count), noun: "more")
                        }
                        if layout.style == .dashboard {
                            Divider().overlay(.white.opacity(0.15))
                            BotList(bots: Array(snapshot.bots.prefix(layout.maxBotRows)),
                                    overflow: HomeWidgetLayout.overflow(total: snapshot.bots.count, shown: min(snapshot.bots.count, layout.maxBotRows)))
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
        }
        .foregroundStyle(.white)
    }
}

private struct ApprovalRow: View {
    let approval: HomeWidgetSnapshot.Approval
    let showsButtons: Bool
    let fullColor: Bool
    let roomy: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Link(destination: HomeWidgetLink.url(botId: approval.botId, threadId: approval.threadId)) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Circle().fill(MausPalette.color(approval.color)).frame(width: 8, height: 8)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("\(approval.chatName) · \(approval.title)")
                            .font(.system(size: 13, weight: .semibold))
                            .lineLimit(1)
                        if roomy, !approval.subtitle.isEmpty {
                            Text(approval.subtitle)
                                .font(.system(size: 12))
                                .foregroundStyle(.white.opacity(0.65))
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
            if showsButtons {
                if approval.quickOptions.isEmpty {
                    Text("Open the chat to answer")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.white.opacity(0.5))
                } else {
                    HStack(spacing: 6) {
                        ForEach(approval.quickOptions, id: \.self) { option in
                            // The Live Activity's intent: it runs in the app,
                            // checks the exact request is still open, and asks
                            // for Face ID before anything but a refusal.
                            Button(intent: AnswerApprovalIntent(threadId: approval.threadId, requestId: approval.requestId,
                                                                choice: option, isPermission: approval.isPermission)) {
                                Text(option)
                                    .font(.system(size: 12, weight: .semibold))
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 26)
                                    .background(Capsule().fill(
                                        OptionCard.isRefusal(option)
                                            ? Color.white.opacity(0.16)
                                            : (fullColor ? MausPalette.color(approval.color) : Color.white.opacity(0.3))
                                    ))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }
}

// MARK: - Bots

struct BotsWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.showsWidgetContainerBackground) private var showsBackground
    let snapshot: HomeWidgetSnapshot
    /// Snapshot rendering only; on a Home Screen the family decides.
    var sizeOverride: HomeWidgetSize? = nil

    private var layout: HomeWidgetLayout { .bots(sizeOverride ?? HomeWidgetFamilies.size(family)) }

    var body: some View {
        Group {
            if !snapshot.hasWorkspace {
                NotPairedView(compact: layout.style == .count)
            } else {
                switch layout.style {
                case .count:
                    BigCount(value: snapshot.workingCount, label: snapshot.workingCount == 1 ? "bot working" : "bots working",
                             symbol: "bolt.fill", stamp: snapshot.generatedAt, prominent: !showsBackground,
                             footnote: "\(snapshot.needsYouCount) need you · \(snapshot.idleCount) idle")
                        .widgetURL(HomeWidgetLink.url())
                case .row, .modules, .dashboard:
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 14) {
                            Tally(value: snapshot.workingCount, label: "Working", symbol: "bolt.fill")
                            Tally(value: snapshot.needsYouCount, label: "Need you", symbol: "hand.raised.fill")
                            Tally(value: snapshot.idleCount, label: "Idle", symbol: "moon.zzz")
                            Spacer(minLength: 0)
                        }
                        if layout.style != .row || layout.maxBotRows > 0 {
                            BotList(bots: Array(snapshot.bots.prefix(layout.maxBotRows)),
                                    overflow: HomeWidgetLayout.overflow(total: snapshot.bots.count, shown: min(snapshot.bots.count, layout.maxBotRows)),
                                    showsLines: layout.style != .row)
                        }
                        if layout.style == .dashboard {
                            Divider().overlay(.white.opacity(0.15))
                            Header(title: "Approvals", count: snapshot.pendingCount, symbol: "hand.raised.fill", stamp: snapshot.generatedAt)
                            if snapshot.approvals.isEmpty {
                                EmptyLine(text: "Nothing waiting on you.")
                            } else {
                                let shown = Array(snapshot.approvals.prefix(layout.maxApprovalRows))
                                ForEach(shown) { ApprovalRow(approval: $0, showsButtons: layout.showsButtons, fullColor: true, roomy: false) }
                                MoreLine(count: HomeWidgetLayout.overflow(total: snapshot.approvals.count, shown: shown.count), noun: "more")
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
        }
        .foregroundStyle(.white)
    }
}

private struct BotList: View {
    let bots: [HomeWidgetSnapshot.BotStatus]
    let overflow: Int
    var showsLines: Bool = true

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if bots.isEmpty {
                EmptyLine(text: "No bots yet.")
            }
            ForEach(bots) { bot in
                Link(destination: HomeWidgetLink.url(botId: bot.id, threadId: bot.threadId)) {
                    HStack(spacing: 8) {
                        MausFaceStill(color: bot.color, state: bot.status == .needsYou ? .curious : (bot.status == .working ? .working : .idle), size: 20)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(bot.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                            if showsLines, !bot.line.isEmpty {
                                Text(bot.line).font(.system(size: 11)).foregroundStyle(.white.opacity(0.6)).lineLimit(1)
                            }
                        }
                        Spacer(minLength: 4)
                        StatusPill(status: bot.status)
                    }
                }
            }
            MoreLine(count: overflow, noun: "more bots")
        }
    }
}

private struct StatusPill: View {
    let status: HomeWidgetSnapshot.BotStatus.Status
    var body: some View {
        let (text, color): (String, Color) = switch status {
        case .needsYou: ("Needs you", Color(hex: "#FACC15"))
        case .working: ("Working", Color(hex: "#34D399"))
        case .idle: ("Idle", Color.white.opacity(0.45))
        }
        Text(text)
            .font(.system(size: 10, weight: .semibold))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .foregroundStyle(color)
            .background(Capsule().stroke(color.opacity(0.6), lineWidth: 1))
            .widgetAccentable()
    }
}

// MARK: - Shared pieces

/// Small: one number, readable across the room. StandBy and CarPlay strip
/// the background (`prominent`), so the number gets heavier there.
private struct BigCount: View {
    let value: Int
    let label: String
    let symbol: String
    let stamp: Date
    let prominent: Bool
    var footnote: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(.white.opacity(0.7))
            Spacer(minLength: 0)
            Text("\(value)")
                .font(.system(size: prominent ? 64 : 54, weight: .bold, design: .rounded))
                .monospacedDigit()
                .minimumScaleFactor(0.5)
                .widgetAccentable()
            Text(label)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white.opacity(0.75))
                .lineLimit(1)
            if let footnote {
                Text(footnote).font(.system(size: 11)).foregroundStyle(.white.opacity(0.5)).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private struct Header: View {
    let title: String
    let count: Int
    let symbol: String
    let stamp: Date

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(.white.opacity(0.8))
            Text(BadgeCount.text(count)).font(.system(size: 22, weight: .bold, design: .rounded)).monospacedDigit().widgetAccentable()
            Spacer(minLength: 0)
            Text(stamp, style: .time).font(.system(size: 10)).foregroundStyle(.white.opacity(0.4))
        }
    }
}

private struct Tally: View {
    let value: Int
    let label: String
    let symbol: String
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("\(value)").font(.system(size: 26, weight: .bold, design: .rounded)).monospacedDigit().widgetAccentable()
            Label(label, systemImage: symbol).font(.system(size: 11, weight: .medium)).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
        }
    }
}

private struct EmptyLine: View {
    let text: String
    var body: some View {
        Text(text).font(.system(size: 13)).foregroundStyle(.white.opacity(0.55))
    }
}

private struct MoreLine: View {
    let count: Int
    let noun: String
    var body: some View {
        if count > 0 {
            Link(destination: HomeWidgetLink.url()) {
                Text("+\(count) \(noun)").font(.system(size: 11, weight: .medium)).foregroundStyle(.white.opacity(0.5))
            }
        }
    }
}

private struct NotPairedView: View {
    let compact: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: "link").font(.system(size: 15, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
            Spacer(minLength: 0)
            Text("Not paired").font(.system(size: compact ? 17 : 20, weight: .bold))
            Text("Open Atomic to connect your computer.")
                .font(.system(size: 12)).foregroundStyle(.white.opacity(0.6)).lineLimit(2)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(HomeWidgetLink.url())
    }
}

// MARK: - Previews (preview fixtures only; the product reads the App Group)

#if DEBUG
enum HomeWidgetPreviewFixtures {
    static let snapshot: HomeWidgetSnapshot = {
        let now = Date()
        return HomeWidgetSnapshot(
            generatedAt: now, paired: true,
            approvals: [
                .init(botId: "p", chatName: "Pepper", color: "purple", threadId: "t1", requestId: "r1",
                      title: "Run shell?", subtitle: "npm run build", quickOptions: ["Allow", "Deny"], isPermission: true, at: now),
                .init(botId: "s", chatName: "Scout", color: "green", threadId: "t2", requestId: "r2",
                      title: "Send the weekly report?", subtitle: "To the Chibitek team", quickOptions: ["Yes", "No"], isPermission: false, at: now),
                .init(botId: "o", chatName: "Ops", color: "blue", threadId: "t3", requestId: "r3",
                      title: "Which branch?", subtitle: "", quickOptions: [], isPermission: false, at: now),
            ],
            bots: [
                .init(id: "p", threadId: "t1", name: "Pepper", color: "purple", status: .needsYou, line: "Waiting on you"),
                .init(id: "s", threadId: "t2", name: "Scout", color: "green", status: .working, line: "Reading the release notes"),
                .init(id: "c", threadId: "t4", name: "Chibi", color: "orange", status: .working, line: "Planning the week"),
                .init(id: "q", threadId: "t5", name: "Quill", color: "pink", status: .idle, line: "Draft saved"),
            ]
        )
    }()
}

#Preview("Approvals", as: .systemMedium) {
    ApprovalsHomeWidget()
} timeline: {
    HomeWidgetEntry(date: .now, snapshot: HomeWidgetPreviewFixtures.snapshot)
}

#Preview("Bots", as: .systemSmall) {
    BotsHomeWidget()
} timeline: {
    HomeWidgetEntry(date: .now, snapshot: HomeWidgetPreviewFixtures.snapshot)
}
#endif
