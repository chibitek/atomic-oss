// Watch-Along on the phone: the wire shape of a watch thread, the checks
// that keep anything but a YouTube id out of the player page, and which
// hosts the player's web view may load in place.
import XCTest
@testable import CompanionCore

final class WatchAlongTests: XCTestCase {
    private func task(_ json: String) throws -> BotTask {
        try JSONDecoder().decode(BotTask.self, from: Data(json.utf8))
    }

    func testDecodesAWatchThreadFromTheComputer() throws {
        let watch = try task(#"{"threadId":"t1","title":"Watch-Along","createdAt":1,"kind":"watch","watch":{"videoId":"dQw4w9WgXcQ","startS":90}}"#)
        XCTAssertEqual(WatchAlong.video(for: watch), WatchVideo(videoId: "dQw4w9WgXcQ", startS: 90))
    }

    func testAnOrdinaryThreadOrAnOlderComputerHasNoVideo() throws {
        XCTAssertNil(WatchAlong.video(for: try task(#"{"threadId":"t1","title":"Chat","createdAt":1}"#)))
        XCTAssertNil(WatchAlong.video(for: try task(#"{"threadId":"t1","title":"Odd","createdAt":1,"kind":"watch"}"#)))
        XCTAssertNil(WatchAlong.video(for: try task(#"{"threadId":"t1","title":"Chat","createdAt":1,"watch":{"videoId":"dQw4w9WgXcQ","startS":0}}"#)))
        XCTAssertNil(WatchAlong.video(for: nil))
    }

    func testRefusesAnythingThatIsNotAYouTubeId() throws {
        for id in ["short", "dQw4w9WgXcQx", "dQw4w9WgXc\"", "dQw4w9WgXc<", "dQw4w9WgXcé"] {
            var bad = BotTask(threadId: "t1", title: "W", createdAt: 1)
            bad.kind = "watch"
            bad.watch = WatchVideo(videoId: id, startS: 0)
            XCTAssertNil(WatchAlong.video(for: bad), id)
            XCTAssertNil(WatchAlong.playerPage(for: WatchVideo(videoId: id, startS: 0)), id)
        }
        XCTAssertNil(WatchAlong.playerPage(for: WatchVideo(videoId: "dQw4w9WgXcQ", startS: -1)))
        XCTAssertNil(WatchAlong.playerPage(for: WatchVideo(videoId: "dQw4w9WgXcQ", startS: WatchAlong.maxStartS + 1)))
    }

    func testThePlayerPageUsesTheOfficialEmbedInline() throws {
        let page = try XCTUnwrap(WatchAlong.playerPage(for: WatchVideo(videoId: "dQw4w9WgXcQ", startS: 42)))
        XCTAssertTrue(page.contains(#"src="https://www.youtube.com/iframe_api""#))
        XCTAssertTrue(page.contains(#"host: "https://www.youtube-nocookie.com""#))
        XCTAssertTrue(page.contains(#"videoId: "dQw4w9WgXcQ""#))
        XCTAssertTrue(page.contains("start: 42, playsinline: 1"))
        XCTAssertTrue(page.contains(#"origin: "https://atomic.example.invalid""#))
        XCTAssertTrue(page.contains("messageHandlers.watchAlong"))
    }

    func testOnlyThePlayerAndItsHostsLoadInPlace() {
        for host in ["www.youtube-nocookie.com", "www.youtube.com", "i.ytimg.com", "rr3---sn-abc.googlevideo.com"] {
            XCTAssertTrue(WatchAlong.staysInPlayer(host: host), host)
        }
        for host in ["evil.com", "youtube.com.evil.com", "notyoutube.com", ""] {
            XCTAssertFalse(WatchAlong.staysInPlayer(host: host), host)
        }
        XCTAssertFalse(WatchAlong.staysInPlayer(host: nil))
    }

    func testErrorSentencesMatchTheDesktop() {
        XCTAssertEqual(WatchAlong.errorMessage(code: 150), "The owner of this video does not allow it to play inside other apps.")
        XCTAssertEqual(WatchAlong.errorMessage(code: 7), "The YouTube player stopped with an error.")
    }
}
