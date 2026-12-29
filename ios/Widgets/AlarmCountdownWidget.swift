// A timer set in Atomic, counting down in the Dynamic Island and on the Lock
// Screen. iOS draws the ringing screen itself.
import ActivityKit
import AlarmKit
import SwiftUI
import WidgetKit

@available(iOS 26.0, *)
struct AlarmCountdownWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<PhoneAlarmMetadata>.self) { context in
            HStack(spacing: 12) {
                Image(systemName: "timer")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(context.attributes.tintColor)
                title(context)
                Spacer(minLength: 8)
                AlarmRemaining(mode: context.state.mode)
                    .font(.system(size: 34, weight: .semibold).monospacedDigit())
                    .foregroundStyle(.white)
            }
            .padding(14)
            .activityBackgroundTint(.black)
            .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    title(context).padding(.leading, 6)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    AlarmRemaining(mode: context.state.mode)
                        .font(.system(size: 28, weight: .semibold).monospacedDigit())
                        .foregroundStyle(context.attributes.tintColor)
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(context.attributes.tintColor)
            } compactTrailing: {
                AlarmRemaining(mode: context.state.mode)
                    .font(.system(size: 14, weight: .semibold).monospacedDigit())
                    .foregroundStyle(context.attributes.tintColor)
                    .frame(maxWidth: 56)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(context.attributes.tintColor)
            }
            .keylineTint(context.attributes.tintColor)
        }
    }

    private func title(_ context: ActivityViewContext<AlarmAttributes<PhoneAlarmMetadata>>) -> some View {
        Text(verbatim: context.attributes.metadata?.title ?? "")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(.white)
            .lineLimit(1)
    }
}

@available(iOS 26.0, *)
private struct AlarmRemaining: View {
    let mode: AlarmPresentationState.Mode

    var body: some View {
        switch mode {
        case let .countdown(countdown):
            Text(timerInterval: min(countdown.startDate, countdown.fireDate)...countdown.fireDate, countsDown: true)
                .multilineTextAlignment(.trailing)
        case let .paused(paused):
            Text(Duration.seconds(paused.totalCountdownDuration - paused.previouslyElapsedDuration), format: .time(pattern: .minuteSecond))
        case .alert:
            Image(systemName: "bell.fill")
        @unknown default:
            EmptyView()
        }
    }
}
