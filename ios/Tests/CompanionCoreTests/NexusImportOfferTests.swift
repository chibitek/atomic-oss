import Foundation
import XCTest
@testable import CompanionCore

final class NexusImportOfferTests: XCTestCase {
    private let copy = """
    **Nexus is now connected.**

    Nexus is your second brain in the cloud.

    **[Yes, copy my memories to Nexus]**  [Not now]
    """

    private func decode(_ json: String) throws -> NexusImportOffer {
        try JSONDecoder().decode(NexusImportOffer.self, from: Data(json.utf8))
    }

    func testOfferKeepsTheCopyAndDrawsTheChoicesAsButtons() throws {
        let body = try JSONSerialization.data(withJSONObject: [
            "status": "offer", "consentCopy": copy, "message": "handoff", "botId": "bot-1",
        ])
        let offer = try JSONDecoder().decode(NexusImportOffer.self, from: body)
        XCTAssertEqual(offer.status, .offer)
        XCTAssertEqual(offer.paragraphs, ["**Nexus is now connected.**", "Nexus is your second brain in the cloud."])
        XCTAssertEqual(offer.yesLabel, "Yes, copy my memories to Nexus")
        XCTAssertEqual(offer.notNowLabel, "Not now")
        XCTAssertEqual(offer.botId, "bot-1")
    }

    func testSignInStatesDecode() throws {
        XCTAssertEqual(try decode(#"{"status":"signIn","reason":"signed_out"}"#).reason, "signed_out")
        XCTAssertEqual(try decode(#"{"status":"signIn","reason":"expired"}"#).status, .signIn)
    }

    func testHiddenAndUnknownStatusesShowNothing() throws {
        XCTAssertEqual(try decode(#"{"status":"hidden","reason":"answered"}"#).status, .hidden)
        XCTAssertEqual(try decode(#"{"status":"somethingNew"}"#).status, .hidden)
    }
}
