import XCTest
@testable import CompanionCore

/// A computer with one Chibi, as the harness answers.
private final class ComputerStub: URLProtocol {
    static let lock = NSLock()
    static var posts: [(path: String, text: String)] = []
    static var bots = ""
    /// What the thread gains once a message is posted; `SENT` becomes that message's text.
    static var after = ""
    static var postStatus = 200
    static var unreachable: Set<String> = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.lock.lock(); defer { Self.lock.unlock() }
        let url = request.url!
        guard !Self.unreachable.contains(url.host!) else { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)); return }
        var status = 200
        var body = "{}"
        switch (request.httpMethod!, url.path) {
        case (_, "/api/health"): body = #"{"app":"openmausbot"}"#
        case (_, "/api/bots"): body = #"{"bots":[\#(Self.bots)],"groups":[]}"#
        case ("POST", let path):
            let sent = try! JSONSerialization.jsonObject(with: Self.read(request)) as! [String: Any]
            Self.posts.append((path, sent["text"] as! String)); status = Self.postStatus
        case (_, "/api/threads/t-chibi/messages"):
            let old = #"{"id":"old","role":"bot","kind":"text","at":1,"text":"Earlier answer"}"#
            let new = Self.posts.last.map { "," + Self.after.replacingOccurrences(of: "SENT", with: $0.text.replacingOccurrences(of: "\n", with: "\\n")) } ?? ""
            body = #"{"messages":[\#(old)\#(new)]}"#
        default: status = 404
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    private static func read(_ request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        let stream = request.httpBodyStream!; stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 1024)
        while case let count = stream.read(&buffer, maxLength: 1024), count > 0 { data.append(buffer, count: count) }
        return data
    }
}

final class ComputerChibisTests: XCTestCase {
    private static func bot(_ id: String, _ more: String) -> String {
        #"{"id":"\#(id)","threadId":"t-\#(id)","name":"\#(id)","title":"","description":"","notifications":true,"color":"blue","unread":false,"modelSelection":{"instanceId":"x","model":"m"},"createdAt":1\#(more)}"#
    }
    private let mine = #"{"id":"mine","role":"user","kind":"text","at":2,"text":"SENT"}"#
    private let answer = #",{"id":"a","role":"bot","kind":"text","at":3,"text":"Forge is on it."}"#
    private let settled = #",{"id":"d","role":"bot","kind":"digest","at":4,"text":"[digest]"}"#

    override func setUp() {
        ComputerStub.posts = []; ComputerStub.postStatus = 200; ComputerStub.unreachable = []
        ComputerStub.bots = [Self.bot("forge", ""), Self.bot("lead", #","chiefOfStaff":true,"section":"Sales""#), Self.bot("chibi", #","chiefOfStaff":true,"builtin":"chibi""#)].joined(separator: ",")
        ComputerStub.after = mine + answer + settled
    }

    private func chibis(_ names: [String], hosts: [String] = ["one"]) -> ComputerChibis {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ComputerStub.self]
        let session = URLSession(configuration: configuration)
        return ComputerChibis(names.map { name in
            .init(name: name, routes: hosts.map { CompanionClient(connection: Connection(name: name, host: $0, port: 8790), token: "t", session: session) })
        }, patience: .milliseconds(300), pollEvery: .milliseconds(20))
    }

    func testInstructionsGoToChibiAndTheReplyComesBack() async {
        let result = await chibis(["Studio"]).send(["computer": .string("studio"), "message": .string("Ask Forge to check the build")], words: "Yes, close it")
        XCTAssertEqual(ComputerStub.posts.map(\.path), ["/api/bots/chibi/messages"])
        let sent = ComputerStub.posts.first?.text ?? ""
        XCTAssertTrue(sent.hasPrefix("Yes, close it\n\n(The person said the words above"), "the person's words come first, unchanged")
        XCTAssertTrue(sent.hasSuffix("That Chibi adds, in its own words: Ask Forge to check the build)"))
        XCTAssertEqual(result, "Chibi on Studio: Sent. It said: Forge is on it.")
    }

    func testAllReachesEveryComputerOnce() async {
        let result = await chibis(["Studio", "Laptop"]).send(["computer": .string("all"), "message": .string("Status?")], words: "Yes, close it")
        XCTAssertEqual(ComputerStub.posts.count, 2)
        XCTAssertTrue(result.hasPrefix("Chibi on Studio: Sent.") && result.contains("Chibi on Laptop: Sent."))
    }

    func testOnlyChibiIsEverReached() async {
        ComputerStub.bots = [Self.bot("lead", #","chiefOfStaff":true,"section":"Sales""#), Self.bot("own", #","chiefOfStaff":true,"personal":true"#)].joined(separator: ",")
        let result = await chibis(["Studio"]).send(["computer": .string("Studio"), "message": .string("Hi")], words: "Yes, close it")
        XCTAssertTrue(ComputerStub.posts.isEmpty)
        XCTAssertTrue(result.contains("Nothing was sent"))
        let unknown = await chibis(["Studio", "Laptop"]).send(["computer": .string("Forge"), "message": .string("Hi")], words: "Yes, close it")
        XCTAssertTrue(ComputerStub.posts.isEmpty && unknown.contains("Studio, Laptop"))
    }

    func testAnUnclearSendIsNotRepeated() async {
        ComputerStub.postStatus = 502
        let result = await chibis(["Studio"], hosts: ["one", "two"]).send(["computer": .string("Studio"), "message": .string("Hi")], words: "Yes, close it")
        XCTAssertEqual(ComputerStub.posts.count, 1)
        XCTAssertTrue(result.contains("may or may not have arrived"))
    }

    func testTheNextRouteIsTried() async {
        ComputerStub.unreachable = ["one"]
        let result = await chibis(["Studio"], hosts: ["one", "two"]).send(["computer": .string("Studio"), "message": .string("Hi")], words: "Yes, close it")
        XCTAssertTrue(result.contains("Forge is on it."))
        ComputerStub.posts = []; ComputerStub.unreachable = ["one", "two"]
        let off = await chibis(["Studio"], hosts: ["one", "two"]).send(["computer": .string("Studio"), "message": .string("Hi")], words: "Yes, close it")
        XCTAssertTrue(off.contains("Nothing was sent") && off.contains("can't be reached"))
    }

    func testLongWorkAndQuestionsAreReported() async {
        ComputerStub.after = mine + answer
        let working = await chibis(["Studio"]).send(["computer": .string("Studio"), "message": .string("Hi")], words: "Yes, close it")
        XCTAssertTrue(working.contains("still working"))
        ComputerStub.after = mine + #",{"id":"o","role":"bot","kind":"options","at":3,"card":{"title":"Run it?","subtitle":"","options":["Yes","No"]}}"#
        let asking = await chibis(["Studio"]).check(["computer": .string("Studio")])
        XCTAssertTrue(asking.contains("waiting for the person"))
        ComputerStub.after = mine + answer + settled
        let done = await chibis(["Studio"]).check([:])
        XCTAssertEqual(done, "Chibi on Studio: It said: Forge is on it.")
    }
}
