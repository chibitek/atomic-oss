// Where voice mode's audio goes, the half that has no audio session.
//
// Voice mode runs in VoiceChat mode for echo cancellation, and VoiceChat
// plays through the earpiece when nothing else is connected. On the phone
// alone that is too quiet, so the app moves it to the speaker. Everywhere
// else the system's choice wins: CarPlay, Bluetooth, AirPods, wired
// headphones, AirPlay. Forcing the speaker there is how the bot's voice
// left the car and came out of the phone in the cup holder.
//
// Ports are compared by their raw `AVAudioSession.Port` value so this can
// be tested on a Mac, where AVAudioSession does not exist.
import Foundation

public enum VoiceRoute {
    public enum Output: Equatable, Sendable {
        /// Move output to the built-in speaker.
        case speaker
        /// Drop any override and follow the system route.
        case system
        /// Leave the session as it is.
        case keep
    }

    public static let receiverPort = "Receiver"
    public static let speakerPort = "Speaker"

    /// What to do with the output for the route the system just picked.
    ///
    /// Only the earpiece earns the speaker. Speaker alone is kept as is: it
    /// is either our own override or the system's choice, and answering it
    /// with `.system` would put the earpiece back and loop. An empty route
    /// is the gap between two devices; the next route change settles it.
    public static func output(for ports: [String]) -> Output {
        if ports.isEmpty { return .keep }
        if ports.allSatisfy({ $0 == receiverPort }) { return .speaker }
        if ports.allSatisfy({ $0 == speakerPort }) { return .keep }
        return .system
    }
}
