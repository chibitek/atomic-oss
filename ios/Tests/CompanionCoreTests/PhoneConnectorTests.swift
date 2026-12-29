import XCTest
@testable import CompanionCore

final class PhoneConnectorTests: XCTestCase {
    func testCatalogIsUsable() throws {
        XCTAssertEqual(Set(PhoneConnector.catalog.map(\.id)).count, PhoneConnector.catalog.count)
        XCTAssertEqual(Set(PhoneConnector.catalog.map(\.endpoint)).count, PhoneConnector.catalog.count)
        for connector in PhoneConnector.catalog { XCTAssertNoThrow(try PhoneMCPClient.validate(endpoint: connector.endpoint, token: nil), connector.id) }
    }

    func testSearchFindsOtherNames() {
        XCTAssertEqual(PhoneConnector.search("jira").map(\.id), ["atlassian"])
        XCTAssertEqual(PhoneConnector.search(" ").count, PhoneConnector.catalog.count)
        XCTAssertTrue(PhoneConnector.search("no such thing").isEmpty)
    }

    func testNamedIgnoresOrdinaryWords() {
        XCTAssertEqual(PhoneConnector.named(in: "What's new in Notion and Jira?").map(\.id), ["notion", "atlassian"])
        XCTAssertTrue(PhoneConnector.named(in: "Close that task on Monday, and ramp up").isEmpty)
        XCTAssertTrue(PhoneConnector.named(in: "I had a notional idea").isEmpty)
    }

    func testOnlyAClearClaimIsALookup() throws {
        func tool(_ annotations: String) throws -> PhoneMCPTool {
            try JSONDecoder().decode(PhoneMCPTool.self, from: Data(#"{"name":"a","inputSchema":{}\#(annotations)}"#.utf8))
        }
        XCTAssertTrue(try tool(#","annotations":{"readOnlyHint":true}"#).isLookup)
        XCTAssertFalse(try tool("").isLookup)
        XCTAssertFalse(try tool(#","annotations":{"readOnlyHint":"true"}"#).isLookup)
        XCTAssertFalse(try tool(#","annotations":{"readOnlyHint":true,"destructiveHint":true}"#).isLookup)
        XCTAssertTrue(try tool(#","annotations":{"destructiveHint":true}"#).isDestructive)
    }

    func testMoneyServices() {
        XCTAssertEqual(PhoneConnector.catalog.first { $0.id == "stripe" }?.handlesMoney, true)
        XCTAssertEqual(PhoneConnector.catalog.first { $0.id == "notion" }?.handlesMoney, false)
    }

    func testNamedServiceComesFirst() throws {
        let filler = (0..<5).map { PhoneAgentTool(id: "x\($0)", description: "Other: find. Find the launch plan page", schema: .object([:])) }
        let notion = PhoneAgentTool(id: "n", description: "Notion: fetch. Get it", schema: .object([:]))
        let kept = try PhoneAgent.selectTools(filler + [notion], question: "Find the launch plan page in Notion", maxCount: 1, catalogLimit: 10_000)
        XCTAssertEqual(kept.map(\.id), ["n"])
    }
}
