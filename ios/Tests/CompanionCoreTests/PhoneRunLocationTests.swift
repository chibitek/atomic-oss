import XCTest
@testable import CompanionCore

final class PhoneRunLocationTests: XCTestCase {
    func testOnDeviceSelectionSaysOnThisIPhone() {
        let location = PhoneRunLocation(ModelSelection(instanceId: "on-device", model: "apple"))
        XCTAssertEqual(location, .onDevice)
        XCTAssertEqual(location.summary, "Runs on this iPhone")
        XCTAssertFalse(location.detail.contains("internet"))
    }

    func testCloudProviderIsNeverDescribedAsOnDevice() throws {
        let provider = try XCTUnwrap(PhoneProviderCatalog.provider("anthropic"))
        let location = PhoneRunLocation(ModelSelection(instanceId: "anthropic", model: "x"))
        XCTAssertEqual(location, .providerCloud(label: provider.label))
        XCTAssertFalse(location.summary.hasPrefix("Runs on this iPhone"))
        XCTAssertTrue(location.detail.contains("internet"))
        XCTAssertTrue(location.detail.contains("No paired computer"))
    }

    func testSubscriptionIDsUseTheirLabelAndUnknownIDsFallBack() {
        XCTAssertEqual(PhoneRunLocation(ModelSelection(instanceId: "ollama", model: "x")), .providerCloud(label: "Ollama Cloud"))
        XCTAssertEqual(PhoneRunLocation(ModelSelection(instanceId: "nope", model: "x")), .providerCloud(label: "nope"))
    }

    func testPhoneBotDescriptionFollowsTheSelectedThread() {
        var workspace = PhoneWorkspace()
        let local = workspace.create()
        XCTAssertEqual(workspace.state(account: nil).bots.first?.description, "Runs on this iPhone")
        XCTAssertTrue(workspace.chooseModel("m", cloud: true, threadID: local.id, account: "a", providerID: "anthropic"))
        XCTAssertFalse(workspace.state(account: "a").bots.first?.description.hasPrefix("Runs on this iPhone") ?? true)
    }

    func testComputerOnlyCommandsGetAnHonestReply() {
        XCTAssertNotNil(PhoneAgent.computerOnlyCommandReply("/goal ship it"))
        XCTAssertNotNil(PhoneAgent.computerOnlyCommandReply("  /GOD"))
        XCTAssertNil(PhoneAgent.computerOnlyCommandReply("/skills"))
        XCTAssertNil(PhoneAgent.computerOnlyCommandReply("what is a goal?"))
    }
}
