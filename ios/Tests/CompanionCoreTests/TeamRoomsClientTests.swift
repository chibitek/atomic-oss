import Foundation
import XCTest
@testable import CompanionCore

private final class TeamRoomsRequestStub: URLProtocol {
    static var responseBody = Data()
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        if let stream = request.httpBodyStream {
            stream.open()
            var data = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let read = stream.read(&buffer, maxLength: buffer.count)
                if read <= 0 { break }
                data.append(buffer, count: read)
            }
            stream.close()
            Self.capturedBody = data
        } else {
            Self.capturedBody = request.httpBody
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class TeamRoomsClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!
    private let roomId = "0f1e2d3c-4b5a-4968-8776-655443322110"

    override func setUp() {
        super.setUp()
        TeamRoomsRequestStub.responseBody = Data()
        TeamRoomsRequestStub.capturedRequest = nil
        TeamRoomsRequestStub.capturedBody = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TeamRoomsRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(connection: Connection(name: "Test", host: "127.0.0.1", port: 8810), token: "paired-token", session: session)
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testReadsTheRoomListAndTheOffState() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"{"enabled": false}"#.utf8)
        let off = try await client.teamRooms()
        XCTAssertFalse(off.enabled)
        XCTAssertEqual(off.rooms, [])

        TeamRoomsRequestStub.responseBody = Data(#"""
        {"enabled": true, "status": {"state": "ready", "userId": "u1", "name": "Kevin Moore", "company": "Moveen"},
         "rooms": [{"id": "0f1e2d3c-4b5a-4968-8776-655443322110", "title": "Acquisition", "isOwner": true, "crossCompany": true,
                    "companies": ["Moveen", "Chibitek"], "unread": 2, "archived": false, "lastMessageAt": "2026-10-02T12:00:00Z"}],
         "defaults": {"expiryDays": 7, "maxUses": 10}}
        """#.utf8)
        let list = try await client.teamRooms()
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms")
        XCTAssertEqual(list.status?.company, "Moveen")
        XCTAssertEqual(list.rooms.first?.companies, ["Moveen", "Chibitek"])
        XCTAssertTrue(list.rooms.first?.crossCompany ?? false)
    }

    func testReadsARoomAndFindsMentions() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"""
        {"id": "0f1e2d3c-4b5a-4968-8776-655443322110", "title": "Acquisition", "isOwner": false, "crossCompany": true,
         "companies": ["Moveen", "Chibitek"], "unread": 0, "archived": false, "lastMessageAt": null, "me": "u2",
         "members": [{"userId": "u1", "name": "Kevin Moore", "company": "Moveen", "role": "owner", "isMe": false}],
         "bots": [{"id": "b1", "displayName": "Acquisition Bot · Kevin", "botName": "Acquisition Bot", "ownerUserId": "u1", "ownerName": "Kevin Moore",
                   "isMine": false, "localBotId": null, "available": true, "share": {"tasks": false}, "dailyTurnCap": 25},
                  {"id": "b2", "displayName": "Chibi", "botName": "Chibi", "ownerUserId": "u2", "ownerName": "Mike", "isMine": true,
                   "localBotId": "x", "available": false, "share": {}, "dailyTurnCap": 25}],
         "messages": [{"id": "m1", "seq": 1, "kind": "human", "author": "Kevin Moore", "authorUserId": "u1", "botId": null,
                       "body": "Acme is the target.", "at": "2026-10-02T12:00:00Z", "mentions": [], "imported": true, "mine": false}],
         "approvals": [{"id": "a1", "botId": "b1", "summary": "Send an email", "approverName": "Kevin Moore", "isMine": false}],
         "pendingTurns": []}
        """#.utf8)
        let room = try await client.teamRoom(id: roomId)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/\(roomId)")
        XCTAssertEqual(room.messages.first?.body, "Acme is the target.")
        XCTAssertEqual(room.approvals.first?.approverName, "Kevin Moore")
        XCTAssertEqual(room.mentionedBots(in: "@Acquisition Bot · Kevin numbers?"), ["b1"])
        XCTAssertEqual(room.mentionedBots(in: "no mention"), [])
        XCTAssertEqual(room.taggableNames, ["Acquisition Bot · Kevin", "Chibi", "Kevin Moore"])
    }

    func testReadsFilesAndOpensOne() async throws {
        let fileId = "1f1e2d3c-4b5a-4968-8776-655443322110"
        TeamRoomsRequestStub.responseBody = Data(#"""
        {"id": "0f1e2d3c-4b5a-4968-8776-655443322110", "title": "chieOS", "isOwner": true, "crossCompany": false, "companies": ["Chibitek"],
         "unread": 0, "archived": false, "sendsFiles": true, "groupTags": ["everyone", "bots", "people"], "members": [], "bots": [], "approvals": [],
         "messages": [
          {"id": "m1", "seq": 1, "kind": "human", "author": "Erick", "body": "chart.png, plan.pdf", "at": "2026-12-24T12:00:00Z", "mentions": [], "imported": false, "mine": true,
           "files": [{"id": "1f1e2d3c-4b5a-4968-8776-655443322110", "name": "chart.png", "mime": "image/png", "size": 3},
                     {"id": "2f1e2d3c-4b5a-4968-8776-655443322110", "name": "plan.pdf", "mime": "application/octet-stream", "size": 9}]},
          {"id": "m2", "seq": 2, "kind": "human", "author": "Erick", "body": "Read it", "at": "2026-12-24T12:01:00Z", "mentions": [], "imported": false, "mine": true}]}
        """#.utf8)
        let room = try await client.teamRoom(id: roomId)
        XCTAssertTrue(room.sendsFiles)
        XCTAssertEqual(room.taggableNames, ["everyone", "bots", "people"])
        XCTAssertEqual(room.messages[0].files?.map(\.isPicture), [true, false])
        XCTAssertEqual(room.messages[0].words, "")
        XCTAssertEqual(room.messages[1].words, "Read it")
        let file = try XCTUnwrap(room.messages[0].files?.first)
        TeamRoomsRequestStub.responseBody = Data([1, 2, 3])
        let opened = try await client.teamRoomFile(roomId: roomId, file: file)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.httpMethod, "GET")
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/\(roomId)/files/\(fileId)")
        XCTAssertEqual(opened.data, Data([1, 2, 3]))
        XCTAssertEqual(opened.filename, "chart.png")
    }

    func testAnOlderComputerDoesNotSendFiles() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"""
        {"id": "0f1e2d3c-4b5a-4968-8776-655443322110", "title": "chieOS", "isOwner": true, "crossCompany": false, "companies": [],
         "unread": 0, "archived": false, "members": [], "bots": [], "approvals": [], "messages": []}
        """#.utf8)
        let room = try await client.teamRoom(id: roomId)
        XCTAssertFalse(room.sendsFiles)
        XCTAssertEqual(room.taggableNames, [])
    }

    func testRepliesAndMarksRead() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"{"ok": true}"#.utf8)
        try await client.postTeamRoomMessage(id: roomId, body: "Thanks", clientMsgId: "c-1")
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.httpMethod, "POST")
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/\(roomId)/messages")
        let body = try JSONSerialization.jsonObject(with: TeamRoomsRequestStub.capturedBody ?? Data()) as? [String: String]
        XCTAssertEqual(body, ["body": "Thanks", "clientMsgId": "c-1"])
        try await client.markTeamRoomRead(id: roomId)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/\(roomId)/read")
    }

    func testRefusesAnUnsafeRoomID() async {
        do {
            _ = try await client.teamRoom(id: "../config")
            XCTFail("expected badURL")
        } catch APIError.badURL {
            // Expected: refused before any request.
        } catch {
            XCTFail("unexpected error: \(error)")
        }
        XCTAssertNil(TeamRoomsRequestStub.capturedRequest)
    }

    func testReadsChannelsApartFromRooms() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"""
        {"enabled": true, "status": {"state": "ready", "userId": "u1", "name": "Erick Grau", "company": "Chibitek"},
         "rooms": [{"kind": "channel", "id": "0f1e2d3c-4b5a-4968-8776-655443322110", "title": "General", "isOwner": true, "crossCompany": false,
                    "companies": ["Chibitek"], "unread": 0, "archived": false, "lastMessageAt": null},
                   {"id": "1f1e2d3c-4b5a-4968-8776-655443322110", "title": "Older room", "isOwner": false, "crossCompany": false,
                    "companies": ["Chibitek"], "unread": 1, "archived": false, "lastMessageAt": null}]}
        """#.utf8)
        let list = try await client.teamRooms()
        XCTAssertEqual(list.channels.map(\.title), ["General"])
        // A computer from before Channels sends no kind: a room.
        XCTAssertEqual(list.plainRooms.map(\.title), ["Older room"])
    }

    func testCreatesAChannelAndARoom() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"{"roomId": "0f1e2d3c-4b5a-4968-8776-655443322110"}"#.utf8)
        let made = try await client.createTeamRoom(title: "General", channel: true)
        XCTAssertEqual(made.roomId, roomId)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.httpMethod, "POST")
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms")
        var body = try JSONSerialization.jsonObject(with: TeamRoomsRequestStub.capturedBody ?? Data()) as? [String: String]
        XCTAssertEqual(body, ["title": "General", "kind": "channel"])
        _ = try await client.createTeamRoom(title: "Deal", channel: false)
        body = try JSONSerialization.jsonObject(with: TeamRoomsRequestStub.capturedBody ?? Data()) as? [String: String]
        XCTAssertEqual(body, ["title": "Deal", "kind": "room"])
    }

    func testPreviewsThenJoinsALink() async throws {
        let link = TeamRoomInviteLink.link(for: String(repeating: "a", count: 43))
        TeamRoomsRequestStub.responseBody = Data(#"""
        {"room": {"id": "0f1e2d3c-4b5a-4968-8776-655443322110", "title": "General"}, "invited_by": "Erick Grau",
         "members": [{"name": "Erick Grau", "company": "Chibitek", "role": "owner"}, {"name": "Guest", "company": null, "role": "member"}],
         "bots": [{"id": "b1", "name": "Chibi · Erick"}], "cross_company": true, "companies": ["Chibitek", "Moveen"], "can_join": true}
        """#.utf8)
        let preview = try await client.previewTeamRoomJoin(link: link)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/join/preview")
        XCTAssertEqual(preview.room.title, "General")
        XCTAssertEqual(preview.invitedBy, "Erick Grau")
        XCTAssertEqual(preview.bots.map(\.name), ["Chibi · Erick"])
        XCTAssertNil(preview.members.last?.company)
        XCTAssertTrue(preview.crossCompany)
        XCTAssertTrue(preview.canJoin)

        TeamRoomsRequestStub.responseBody = Data(#"{"roomId": "0f1e2d3c-4b5a-4968-8776-655443322110", "kind": "channel"}"#.utf8)
        let joined = try await client.joinTeamRoom(link: link)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/join")
        let body = try JSONSerialization.jsonObject(with: TeamRoomsRequestStub.capturedBody ?? Data()) as? [String: String]
        XCTAssertEqual(body, ["link": link])
        XCTAssertEqual(joined.kind, "channel")
    }

    func testMakesListsAndTurnsOffInviteLinks() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"""
        {"link": "https://auth.example.invalid/atomic/join/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
         "invite": {"id": "2f1e2d3c-4b5a-4968-8776-655443322110", "room_id": "0f1e2d3c-4b5a-4968-8776-655443322110",
                    "expires_at": "2099-01-01T00:00:00.000Z", "max_uses": null, "uses": 0, "revoked_at": null, "created_at": "2026-11-18T00:00:00Z"}}
        """#.utf8)
        let made = try await client.createTeamRoomInvite(id: roomId, expiryDays: 30, maxUses: nil)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/\(roomId)/invites")
        let body = try JSONSerialization.jsonObject(with: TeamRoomsRequestStub.capturedBody ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["expiryDays"] as? Int, 30)
        XCTAssertTrue(body?["maxUses"] is NSNull, "no limit is sent as null")
        XCTAssertNil(made.invite.maxUses)
        XCTAssertEqual(made.invite.state(), .active)

        TeamRoomsRequestStub.responseBody = Data(#"""
        {"invites": [
            {"id": "a", "room_id": "r", "expires_at": "2000-01-01T00:00:00Z", "max_uses": 10, "uses": 1, "revoked_at": null, "created_at": "2000-01-01T00:00:00Z"},
            {"id": "b", "room_id": "r", "expires_at": "2099-01-01T00:00:00Z", "max_uses": 1, "uses": 1, "revoked_at": null, "created_at": "2000-01-01T00:00:00Z"},
            {"id": "c", "room_id": "r", "expires_at": "2099-01-01T00:00:00Z", "max_uses": 10, "uses": 0, "revoked_at": "2026-01-01T00:00:00Z", "created_at": "2000-01-01T00:00:00Z"}],
         "joined": [{"inviteId": "b", "name": "Kevin Moore", "company": "Moveen"}]}
        """#.utf8)
        let list = try await client.teamRoomInvites(id: roomId)
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.httpMethod, "GET")
        XCTAssertEqual(list.invites.map { $0.state() }, [.expired, .usedUp, .revoked])
        XCTAssertEqual(list.joined.first?.name, "Kevin Moore")

        TeamRoomsRequestStub.responseBody = Data(#"{"ok": true}"#.utf8)
        try await client.revokeTeamRoomInvite(inviteId: "2f1e2d3c-4b5a-4968-8776-655443322110")
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.httpMethod, "DELETE")
        XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, "/api/team-rooms/invites/2f1e2d3c-4b5a-4968-8776-655443322110")
    }

    func testRoomActionsReachTheirRoutes() async throws {
        TeamRoomsRequestStub.responseBody = Data(#"{"ok": true}"#.utf8)
        let other = "1f1e2d3c-4b5a-4968-8776-655443322110"
        let cases: [(String, String, () async throws -> Void)] = [
            ("POST", "/api/team-rooms/\(roomId)/archive", { try await self.client.archiveTeamRoom(id: self.roomId) }),
            ("POST", "/api/team-rooms/\(roomId)/leave", { try await self.client.leaveTeamRoom(id: self.roomId) }),
            ("POST", "/api/team-rooms/\(roomId)/bots", { try await self.client.addTeamRoomBot(id: self.roomId, botId: "iphone-chibi") }),
            ("DELETE", "/api/team-rooms/bots/\(other)", { try await self.client.removeTeamRoomBot(roomBotId: other) }),
            ("DELETE", "/api/team-rooms/\(roomId)/members/\(other)", { try await self.client.removeTeamRoomMember(id: self.roomId, userId: other) }),
            ("POST", "/api/team-rooms/\(roomId)/save-to-nexus", { try await self.client.saveTeamRoomToNexus(id: self.roomId, messageId: "m1") }),
        ]
        for (method, path, call) in cases {
            try await call()
            XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.httpMethod, method, path)
            XCTAssertEqual(TeamRoomsRequestStub.capturedRequest?.url?.path, path)
        }
        let body = try JSONSerialization.jsonObject(with: TeamRoomsRequestStub.capturedBody ?? Data()) as? [String: String]
        XCTAssertEqual(body, ["messageId": "m1"])
    }

    func testRefusesUnsafeIDsOnRoomActions() async {
        TeamRoomsRequestStub.capturedRequest = nil
        do {
            try await client.removeTeamRoomMember(id: roomId, userId: "../../config")
            XCTFail("expected badURL")
        } catch APIError.badURL {
        } catch {
            XCTFail("unexpected error: \(error)")
        }
        do {
            try await client.addTeamRoomBot(id: roomId, botId: "../x")
            XCTFail("expected badURL")
        } catch APIError.badURL {
        } catch {
            XCTFail("unexpected error: \(error)")
        }
        XCTAssertNil(TeamRoomsRequestStub.capturedRequest)
    }

    func testReadsInviteLinksTheWayTheComputerDoes() {
        let token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde"
        XCTAssertEqual(token.count, 43)
        XCTAssertEqual(TeamRoomInviteLink.token(from: "https://auth.example.invalid/atomic/join/\(token)"), token)
        XCTAssertEqual(TeamRoomInviteLink.token(from: "  https://auth.example.invalid/atomic/join/\(token)?x=1 "), token)
        XCTAssertEqual(TeamRoomInviteLink.token(from: "chibi://join/\(token)"), token)
        XCTAssertEqual(TeamRoomInviteLink.token(from: token), token)
        XCTAssertNil(TeamRoomInviteLink.token(from: "https://evil.example/atomic/join/\(token)"))
        XCTAssertNil(TeamRoomInviteLink.token(from: "chibi://join/short"))
        XCTAssertNil(TeamRoomInviteLink.token(from: "chibi://pair?code=1"))
    }

    func testAddMyBotOffersOnlyBotsThatMayJoin() throws {
        func bot(_ id: String, builtin: String? = nil, personal: Bool? = nil, hidden: Bool? = nil) -> Bot {
            var bot = Bot(id: id, threadId: "t", name: id, title: "", description: "", notifications: true, color: "green",
                          unread: false, modelSelection: ModelSelection(instanceId: "engine", model: "default"), createdAt: 1)
            bot.builtin = builtin
            bot.personal = personal
            bot.hidden = hidden
            return bot
        }
        let mine = [bot("chibi", builtin: "chibi"), bot("private", personal: true), bot("hidden", hidden: true), bot("scout"), bot("already")]
        func room(kind: String) throws -> TeamRoomDetail {
            try JSONDecoder().decode(TeamRoomDetail.self, from: Data("""
            {"kind": "\(kind)", "id": "r", "title": "T", "isOwner": true, "crossCompany": false, "companies": [], "archived": false,
             "members": [], "messages": [], "approvals": [],
             "bots": [{"id": "rb1", "displayName": "Already · Erick", "botName": "Already", "ownerName": "Erick Grau",
                       "isMine": true, "localBotId": "already", "available": true}]}
            """.utf8))
        }
        XCTAssertEqual(try room(kind: "room").addableBots(from: mine).map(\.id), ["chibi", "scout"])
        // In a channel each person brings their own Chibi and nothing else.
        XCTAssertEqual(try room(kind: "channel").addableBots(from: mine).map(\.id), ["chibi"])
    }
}
