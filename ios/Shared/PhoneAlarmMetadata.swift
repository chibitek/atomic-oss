import AlarmKit

/// What the countdown on the Lock Screen needs beyond what AlarmKit carries.
@available(iOS 26.0, *)
nonisolated struct PhoneAlarmMetadata: AlarmMetadata {
    var title: String
}
