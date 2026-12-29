import XCTest
@testable import CompanionCore

final class PocketChibiProtocolTests: XCTestCase {
    private func decode(_ json: String) -> PocketChibiDeviceMessage? { .decode(Data(json.utf8)) }

    func testFragmentsJoinBackAtEverySize() {
        let message = Data((0..<4096).map { UInt8($0 % 251) })
        for limit in [20, 182, 512, 5000] {
            let fragments = PocketChibiFraming.fragments(message, limit: limit)
            XCTAssertTrue(fragments.allSatisfy { $0.count <= limit })
            var reader = PocketChibiReassembler()
            XCTAssertEqual(fragments.compactMap { reader.add($0) }, [message])
        }
    }

    func testReassemblerFollowsTheFramingRules() {
        var reader = PocketChibiReassembler()
        XCTAssertNil(reader.add(Data([2, 65])), "a continuation without a first fragment")
        XCTAssertNil(reader.add(Data([1, 65])))
        XCTAssertEqual(reader.add(Data([3, 66])), Data([66]), "a first fragment discards the unfinished message")
        XCTAssertNil(reader.add(Data()))
        XCTAssertNil(reader.add(Data([1] + [UInt8](repeating: 65, count: 4096))))
        XCTAssertNil(reader.add(Data([2, 65])), "over the limit is discarded")
        XCTAssertTrue(PocketChibiFraming.fragments(Data(count: 4097), limit: 182).isEmpty)
    }

    func testDeviceMessages() {
        XCTAssertEqual(decode(#"{"t":"hello","v":1,"fw":"0.1","later":true}"#), .hello(version: 1, firmware: "0.1"))
        XCTAssertEqual(decode(#"{"t":"hello","v":1,"fw":"0.1","model":"bk7259"}"#), .hello(version: 1, firmware: "0.1", model: "bk7259"))
        XCTAssertEqual(decode(#"{"t":"status","battery":80,"charging":true}"#), .status(battery: 80, charging: true))
        XCTAssertEqual(decode(#"{"t":"ptt_up","turn":65535,"frames":12}"#), .pttUp(turn: 65535, frames: 12))
        XCTAssertEqual(decode(#"{"t":"metric","turn":1,"first_audio_ms":900}"#), .metric(turn: 1, firstAudioMilliseconds: 900))
        XCTAssertEqual(decode(#"{"t":"wifi_saved","ssids":["Home"],"error":"Full"}"#), .wifiSaved(ssids: ["Home"], error: "Full"))
        XCTAssertEqual(decode(#"{"t":"wifi_found","networks":[{"ssid":"Home","rssi":-40,"secure":true}]}"#),
                       .wifiFound([.init(ssid: "Home", rssi: -40, secure: true)]))
        for bad in [#"{"t":"new"}"#, #"{"t":"ptt_down"}"#, #"{"t":"ptt_down","turn":65536}"#, #"{"t":"ptt_up","turn":1,"frames":-1}"#,
                    #"{"t":"status","battery":101}"#, "[]", ""] { XCTAssertNil(decode(bad), bad) }
    }

    private func edited<Value>(_ value: Value, _ edit: (inout Value) -> Void) -> Value {
        var value = value
        edit(&value)
        return value
    }

    func testSettingsMatchTheSpec() {
        let sent = #"{"t":"settings","volume":40,"muted":true,"brightness":25,"sleep_s":60,"text_size":"medium","voice":false,"sounds":false,"voice_id":"abc","voice_name":"Aria","speed":90,"mic":"low","pause_ms":2000,"length":"long","language":"ja","quiet":true,"quiet_from":1320,"quiet_to":420}"#
        let settings = edited(PocketChibiSettings()) {
            $0.volume = 40; $0.muted = true; $0.brightness = 25; $0.sleepSeconds = 60; $0.textSize = .medium; $0.voice = false
            $0.sounds = false; $0.voiceID = "abc"; $0.voiceName = "Aria"; $0.speed = 90; $0.microphone = .low; $0.pauseMilliseconds = 2000; $0.length = .long; $0.language = "ja"; $0.quiet = true
        }
        XCTAssertEqual(decode(sent), .settings(settings))
        XCTAssertNil(decode(#"{"t":"settings","volume":40}"#))
        let newer = sent.replacingOccurrences(of: #""sounds":false"#, with: #""sounds":false,"wake":true"#)
        XCTAssertEqual(decode(newer), .settings(edited(settings) { $0.wake = true }))
        XCTAssertEqual(decode(#"{"t":"ptt_down","turn":3,"wake":true}"#), .pttDown(turn: 3, wake: true))
        XCTAssertEqual(decode(#"{"t":"ptt_down","turn":3}"#), .pttDown(turn: 3))
        let change = edited(PocketChibiSettingsChange()) { $0.volume = 30; $0.muted = false; $0.textSize = .small; $0.quietFrom = 0 }
        XCTAssertEqual(PocketChibiPhoneMessage.set(change).encoded(),
                       [Data(#"{"muted":false,"quiet_from":0,"t":"set","text_size":"small","volume":30}"#.utf8)])
    }

    func testQuietHoursCrossMidnightAndSilenceAnswers() {
        let night = edited(PocketChibiSettings()) { $0.quiet = true }
        for (minute, quiet) in [(1319, false), (1320, true), (0, true), (419, true), (420, false)] {
            XCTAssertEqual(night.isQuiet(at: minute), quiet, "\(minute)")
            XCTAssertEqual(night.speaks(at: minute), !quiet, "\(minute)")
        }
        let noon = edited(night) { $0.quietFrom = 720; $0.quietTo = 780 }
        XCTAssertTrue(noon.isQuiet(at: 720)); XCTAssertFalse(noon.isQuiet(at: 780))
        XCTAssertFalse(edited(noon) { $0.quietTo = 720 }.isQuiet(at: 720), "no length means never")
        XCTAssertFalse(PocketChibiSettings().isQuiet(at: 0))
        for silent in [edited(PocketChibiSettings()) { $0.muted = true }, edited(PocketChibiSettings()) { $0.voice = false },
                       edited(PocketChibiSettings()) { $0.volume = 0 }] { XCTAssertFalse(silent.speaks(at: 720)) }
    }

    func testSpokenSettingsAreCheckedBeforeTheyAreSent() throws {
        typealias Tool = PocketChibiSettingsTool
        let call = try XCTUnwrap(PhoneAgent.call(from: #"{"tool":"pocket_chibi_settings","arguments":{"volume":250,"speed":10,"muted":false,"text_size":"medium"}}"#,
                                                 available: [Tool.id]))
        XCTAssertEqual(Tool.change(from: call.arguments), edited(.init()) { $0.volume = 100; $0.speed = 70; $0.muted = false; $0.textSize = .medium })
        XCTAssertEqual(Tool.change(from: ["language": .string("iphone"), "quiet_from": .string("22:30")]),
                       edited(.init()) { $0.language = ""; $0.quietFrom = 1350; $0.quiet = true })
        for code in ["en", "es", "ja", "ko", "zh"] { XCTAssertEqual(Tool.change(from: ["language": .string(code)])?.language, code) }
        XCTAssertEqual(Tool.change(from: ["mic": .string("low"), "pause_ms": .number(9000)]), edited(.init()) { $0.microphone = .low; $0.pauseMilliseconds = 3000 })
        XCTAssertNil(Tool.change(from: ["mic": .string("loud")]))
        let aria = try XCTUnwrap(PocketChibiVoice(id: "abc", name: "Aria"))
        XCTAssertEqual(Tool.change(from: ["speaker": .string("aria")], voices: [aria])?.voiceID, "abc")
        XCTAssertEqual(Tool.change(from: ["speaker": .string("Same as Atomic")], voices: [aria])?.voiceID, "")
        for bad: [String: PhoneToolJSON] in [[:], ["wifi_password": .string("x")], ["forget": .bool(true)], ["volume": .string("loud")], ["speaker": .string("Nobody")],
                                             ["language": .string("fr")], ["text_size": .string("huge")], ["quiet_to": .string("24:00")], ["length": .string("epic")]] {
            XCTAssertNil(Tool.change(from: bad, voices: [aria]), "\(bad)")
        }
        let text = PocketChibiToolPolicy.instructions(language: "en", device: PocketChibiSettings().summary)
        XCTAssertTrue(text.contains("volume 70") && text.contains("large text") && text.contains(Tool.id))
        XCTAssertFalse(PocketChibiToolPolicy.instructions(language: "en").contains(Tool.id))
    }

    func testClockAndVoices() throws {
        XCTAssertEqual(PocketChibiPhoneMessage.clock(minute: 61).encoded(), [Data(#"{"minute":61,"t":"clock"}"#.utf8)])
        XCTAssertNil(PocketChibiVoice(id: String(repeating: "a", count: 65), name: "x"))
        XCTAssertNil(PocketChibiVoice(id: "", name: "x"))
        let long = try XCTUnwrap(PocketChibiVoice(id: String(repeating: "a", count: 64), name: String(repeating: "声", count: 40)))
        XCTAssertEqual(long.name.utf8.count, 39)
        let sent = PocketChibiPhoneMessage.voices(Array(repeating: long, count: PocketChibiVoice.maximum)).encoded()
        XCTAssertEqual(sent.count, 1)
        XCTAssertLessThanOrEqual(sent[0].count, PocketChibi.maxControlBytes)
    }

    func testPhoneMessagesMatchTheSpec() throws {
        XCTAssertEqual(PocketChibiPhoneMessage.speak(turn: 7).encoded(), [Data(#"{"frame_ms":20,"rate":24000,"t":"speak","turn":7}"#.utf8)])
        XCTAssertEqual(PocketChibiPhoneMessage.wifiAdd(ssid: "A/B", password: "").encoded(), [Data(#"{"password":"","ssid":"A/B","t":"wifi_add"}"#.utf8)])
        let lan = try XCTUnwrap(PocketChibiPhoneMessage.lan(.init(id: "X", key: Data(count: 32))).encoded().first)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: lan) as? [String: String])
        XCTAssertEqual(object["key"].flatMap { Data(base64Encoded: $0) }?.count, 32)
    }

    func testLongReplyTextIsSplitAndOtherLongTextIsShortened() throws {
        let text = String(repeating: "\u{1}é👩‍👩‍👧", count: 400)
        let parts = PocketChibiPhoneMessage.text(turn: 1, text: text).encoded()
        XCTAssertTrue(parts.allSatisfy { $0.count <= PocketChibi.maxControlBytes })
        let joined = try parts.map { try XCTUnwrap((JSONSerialization.jsonObject(with: $0) as? [String: Any])?["text"] as? String) }.joined()
        XCTAssertEqual(joined, text)
        let heard = PocketChibiPhoneMessage.heard(turn: 1, text: text).encoded()
        XCTAssertEqual(heard.count, 1)
        XCTAssertLessThanOrEqual(heard[0].count, PocketChibi.maxControlBytes)
    }

    func testNetworkAndBondMessagesStayOnBluetooth() {
        let identity = PocketChibiLinkIdentity(id: "X", key: Data())
        for message: PocketChibiPhoneMessage in [.wifiScan, .wifiAdd(ssid: "a", password: "b"), .wifiRemove(ssid: "a"), .lan(identity), .unpair] {
            XCTAssertFalse(message.allowed(over: .lan))
            XCTAssertTrue(message.allowed(over: .bluetooth))
        }
        XCTAssertTrue(PocketChibiPhoneMessage.done(turn: 1).allowed(over: .lan))
        XCTAssertFalse(PocketChibiDeviceMessage.wifiFound([]).allowed(over: .lan))
        XCTAssertFalse(PocketChibiDeviceMessage.wifiSaved(ssids: [], error: nil).allowed(over: .lan))
        XCTAssertTrue(PocketChibiDeviceMessage.pttDown(turn: 1).allowed(over: .lan))
    }

    func testToolPolicyNeedsBothTheEndpointAndTheExactName() {
        typealias Policy = PocketChibiToolPolicy
        XCTAssertTrue(Policy.allows(endpoint: Policy.nexus, tool: "memory_search"))
        XCTAssertTrue(Policy.allows(endpoint: Policy.mochii, tool: "list_tasks"))
        XCTAssertFalse(Policy.allows(endpoint: Policy.mochii, tool: "memory_search"))
        XCTAssertFalse(Policy.allows(endpoint: URL(string: "https://api.nexus.example.invalid.example.com/mcp")!, tool: "memory_search"))
        XCTAssertFalse(Policy.allows(endpoint: URL(string: "https://api.nexus.example.invalid/mcp/")!, tool: "memory_search"))
        for tool in ["memory_write", "memory_delete", "Memory_Search", "qbo_list_invoices", "paw_push", "relay_send", ""] {
            XCTAssertFalse(Policy.allows(endpoint: Policy.nexus, tool: tool), tool)
        }
        for tool in ["create_task", "get_finance_reports", "get_profit_and_loss", "delete_task"] {
            XCTAssertFalse(Policy.allows(endpoint: Policy.mochii, tool: tool), tool)
        }
        // The task changes run from Pocket Chibi only, with known arguments only. `allows` also covers the iPhone chat.
        for tool in ["complete_task", "create_task", "update_task", "add_comment"] {
            XCTAssertFalse(Policy.allows(endpoint: Policy.mochii, tool: tool), tool)
            XCTAssertTrue(Policy.changes(endpoint: Policy.mochii, tool: tool), tool)
            XCTAssertFalse(Policy.changes(endpoint: Policy.nexus, tool: tool), tool)
        }
        XCTAssertEqual(Policy.mochiiChanges.count, 4)
        XCTAssertFalse(Policy.changes(endpoint: Policy.mochii, tool: "delete_task"))
        let id = PhoneToolJSON.string("task-1")
        XCTAssertTrue(Policy.allowsChange(endpoint: Policy.mochii, tool: "complete_task", arguments: ["id": id]))
        XCTAssertFalse(Policy.allowsChange(endpoint: URL(string: "https://mochii-mcp.example.invalid.example.com/api/mcp")!, tool: "complete_task", arguments: ["id": id]))
        XCTAssertFalse(Policy.allowsChange(endpoint: Policy.mochii, tool: "delete_task", arguments: ["id": id]))
        XCTAssertFalse(Policy.allowsChange(endpoint: Policy.mochii, tool: "update_task", arguments: ["id": id, "waiting_on_human": .bool(true)]))
        let schema = PhoneToolJSON.object(["type": .string("object"), "properties": .object(["id": id, "is_private": id])])
        XCTAssertEqual(Policy.schema(schema, endpoint: Policy.mochii, tool: "update_task"), .object(["type": .string("object"), "properties": .object(["id": id])]))
        XCTAssertEqual(Policy.schema(schema, endpoint: Policy.mochii, tool: "get_task"), schema)
        for tool in Policy.nexusTools.union(Policy.mochiiTools) {
            for word in ["qbo", "finance", "profit", "create", "update", "delete", "write", "send", "share", "slack"] {
                XCTAssertFalse(tool.contains(word), tool)
            }
        }
    }
}
