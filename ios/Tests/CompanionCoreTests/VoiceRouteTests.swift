// Voice mode's output: the earpiece becomes the speaker, every other route
// is left to the system. Getting this wrong is the bot talking out of the
// phone while the car or the AirPods sit silent.
import XCTest
@testable import CompanionCore

final class VoiceRouteTests: XCTestCase {
    func testPhoneAloneMovesTheEarpieceToTheSpeaker() {
        XCTAssertEqual(VoiceRoute.output(for: ["Receiver"]), .speaker)
    }

    func testSpeakerIsKeptSoTheOverrideDoesNotLoop() {
        // Our own override fires a route change that lands here.
        XCTAssertEqual(VoiceRoute.output(for: ["Speaker"]), .keep)
    }

    func testCarPlayFollowsTheSystem() {
        XCTAssertEqual(VoiceRoute.output(for: ["CarAudio"]), .system)
    }

    func testBluetoothAndAirPodsFollowTheSystem() {
        XCTAssertEqual(VoiceRoute.output(for: ["BluetoothHFP"]), .system)
        XCTAssertEqual(VoiceRoute.output(for: ["BluetoothA2DPOutput"]), .system)
        XCTAssertEqual(VoiceRoute.output(for: ["BluetoothLE"]), .system)
    }

    func testWiredAndAirPlayFollowTheSystem() {
        XCTAssertEqual(VoiceRoute.output(for: ["Headphones"]), .system)
        XCTAssertEqual(VoiceRoute.output(for: ["USBAudio"]), .system)
        XCTAssertEqual(VoiceRoute.output(for: ["AirPlay"]), .system)
    }

    func testAnyExternalOutputBeatsTheBuiltInOnes() {
        XCTAssertEqual(VoiceRoute.output(for: ["Speaker", "CarAudio"]), .system)
        XCTAssertEqual(VoiceRoute.output(for: ["Receiver", "BluetoothHFP"]), .system)
    }

    func testEmptyRouteWaitsForTheNextChange() {
        XCTAssertEqual(VoiceRoute.output(for: []), .keep)
    }
}
