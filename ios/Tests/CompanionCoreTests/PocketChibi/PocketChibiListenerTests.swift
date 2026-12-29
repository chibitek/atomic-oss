import Network
import XCTest
@testable import CompanionCore

/// A real TLS connection on this Mac's loopback, playing the device.
@MainActor final class PocketChibiListenerTests: XCTestCase {
    private func wait(_ what: String, until done: () -> Bool) async throws {
        for _ in 0..<500 where !done() { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(done(), what)
    }

    func testThePairedDeviceConnectsAndTalksBothWays() async throws {
        let identity = try XCTUnwrap(PocketChibiLinkIdentity.make())
        var messages: [PocketChibiDeviceMessage] = [], frames = 0, downs = 0
        let listener = PocketChibiListener(identity: identity) { event in
            switch event {
            case let .message(message): messages.append(message)
            case let .uplink(data): frames += PocketChibiAudioPacket(data)?.frames.count ?? 0
            case .down: downs += 1
            case .ready: break
            }
        }
        try listener.start(advertised: false)
        defer { listener.stop() }
        try await wait("listening") { (listener.port ?? 0) != 0 }
        let device = NWConnection(host: "127.0.0.1", port: .init(rawValue: try XCTUnwrap(listener.port))!, using: PocketChibiListener.parameters(identity))
        var received = Data()
        device.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, _, _ in received = data ?? Data() }
        device.start(queue: .main)
        let hello = try XCTUnwrap(PocketChibiRecord.control(Data(#"{"t":"hello","v":1}"#.utf8)).encoded)
        let networks = try XCTUnwrap(PocketChibiRecord.control(Data(#"{"t":"wifi_saved","ssids":[]}"#.utf8)).encoded)
        let audio = try XCTUnwrap(PocketChibiRecord.audio(PocketChibiAudioPacket(turn: 1, index: 0, frames: [Data([1])]).encoded).encoded)
        device.send(content: networks + hello + audio, completion: .idempotent)
        try await wait("records") { frames == 1 }
        XCTAssertEqual(messages, [.hello(version: 1, firmware: "")], "network messages are ignored here")
        listener.send(.wifiScan)
        listener.send(.hello)
        try await wait("reply") { !received.isEmpty }
        XCTAssertEqual(received, PocketChibiRecord.control(Data(#"{"t":"hello","v":1}"#.utf8)).encoded)
        device.send(content: Data([1, 0xff, 0xff]), completion: .idempotent)
        try await wait("oversize closes") { downs == 1 }
        XCTAssertFalse(listener.canSendAudio)
        device.cancel()
    }

    func testAnotherKeyIsRefused() async throws {
        let identity = try XCTUnwrap(PocketChibiLinkIdentity.make())
        var events = 0
        let listener = PocketChibiListener(identity: identity) { _ in events += 1 }
        try listener.start(advertised: false)
        defer { listener.stop() }
        try await wait("listening") { (listener.port ?? 0) != 0 }
        let wrong = PocketChibiLinkIdentity(id: identity.id, key: Data(count: 32))
        let stranger = NWConnection(host: "127.0.0.1", port: .init(rawValue: try XCTUnwrap(listener.port))!, using: PocketChibiListener.parameters(wrong))
        var refused = false, connected = false
        stranger.stateUpdateHandler = { state in
            MainActor.assumeIsolated {
                switch state {
                case .ready: connected = true
                case .failed, .waiting: refused = true
                default: break
                }
            }
        }
        stranger.start(queue: .main)
        try await wait("refused") { refused }
        XCTAssertFalse(connected)
        XCTAssertFalse(listener.canSendAudio)
        XCTAssertEqual(events, 0)
        stranger.cancel()
    }
}
