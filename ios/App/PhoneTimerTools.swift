import AppIntents
import CompanionCore
import SwiftUI

/// The timers Chibi sets when the rules in `TimerCommand` did not know the words.
/// They live in `PhoneTimerCenter`, like every other timer.
extension PhoneTimerCenter {
    /// One set per question, so a timer is not started twice.
    func tools(for policy: PhoneToolPolicy) -> [PhoneLocalTool] {
        refresh()
        var started: [PhoneTimer] = []
        return PhoneTimers.tools(countdowns).map { tool in
            if tool.id == PhoneTimers.setID {
                return .init(tool: tool, progress: String(localized: "Setting a timer")) { arguments in
                    do {
                        let timer = try PhoneTimers.new(arguments)
                        guard !started.contains(where: { $0.duration == timer.duration && $0.label == timer.label }) else {
                            return "Already started for this question. For a second one of the same length, give it another name."
                        }
                        guard self.countdowns.count(where: { !$0.isDone() }) < PhoneTimers.most else {
                            return "Not set. \(PhoneTimers.most) timers are already running, which is the most."
                        }
                        let (reply, isSet) = await self.set(timer, waits: policy == .askOnScreen)
                        if isSet { started.append(timer) }
                        return "\(reply) Tell them this in a few words."
                    } catch { return (error as? PhoneTimers.Invalid)?.message ?? "The timer was not set." }
                }
            }
            return .init(tool: tool, progress: String(localized: "Stopping a timer")) { arguments in
                let found = PhoneTimers.matching(arguments, in: self.countdowns)
                guard !found.isEmpty else { return "Nothing was stopped. No single timer matches. Timers now: \(PhoneTimers.list(self.countdowns))." }
                self.stop(found.map(\.id))
                return "Stopped \(found.count == 1 ? "it" : "\(found.count) timers")."
            }
        }
    }
}

/// Runs in Atomic when the person stops a ringing timer, so Pocket Chibi stops too.
struct StopTimerIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stop timer"
    static var isDiscoverable = false

    @Parameter(title: "Timer") var timer: String

    init() {}
    init(timer: String) { self.timer = timer }

    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: timer) { await PhoneTimerCenter.shared.stop([id]) }
        return .result()
    }
}

struct PhoneTimerSection: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    let access: PhoneTimerCenter

    var body: some View {
        Section {
            ForEach(access.book.timers) { timer in
                HStack {
                    Text(verbatim: PhoneTimerCenter.title(timer))
                    Spacer()
                    if timer.isDone() { Text("Done").foregroundStyle(.secondary) } else {
                        if timer.kind == .alarm { Text(timer.endsAt, style: .time).foregroundStyle(.secondary) }
                        else { Text(timerInterval: Date.now...timer.endsAt).monospacedDigit().foregroundStyle(.secondary) }
                    }
                    Button("Stop") { access.stop([timer.id]) }.buttonStyle(.borderless)
                }
            }
            if PhoneTimerCenter.hasAlarms {
                if access.alarmsAllowed {
                    LabeledContent("Alarm sound", value: String(localized: "On"))
                } else {
                    Button("Turn on alarm sound") {
                        if access.canAsk { Task { await access.askPermission() } }
                        else if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
                    }
                    .accessibilityIdentifier("phone-timer-alarms")
                }
            }
        } header: { Text("Timers") } footer: {
            Text("Ask Chibi for a timer here or on Pocket Chibi. It rings on this iPhone, and on Pocket Chibi too. Without the alarm sound, this iPhone shows a notification instead.")
        }
        .onChange(of: scenePhase, initial: true) {
            access.refresh()
            access.checkAllowed()
        }
    }
}
