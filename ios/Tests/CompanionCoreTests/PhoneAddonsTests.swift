import XCTest
@testable import CompanionCore

final class PhoneAddonsTests: XCTestCase {
    private func bundled(_ name: String) throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try String(contentsOf: root.appendingPathComponent("Addons/ponytail/skills/\(name)/SKILL.md"), encoding: .utf8)
    }

    func testPonytailInstructionsDropFrontMatterOnly() throws {
        let text = try bundled("ponytail")
        let instructions = PhoneAddons.ponytailInstructions(text)
        XCTAssertTrue(instructions.hasPrefix(PhoneAddons.ponytailTitle + "\n\n"))
        XCTAssertFalse(instructions.contains("description: >"))
        XCTAssertTrue(text.contains(PhoneAddons.body(text)))
        XCTAssertLessThan(instructions.utf8.count, 16 * 1024)
    }

    func testEverySubSkillIsAValidPhoneSkill() throws {
        for name in PhoneAddons.ponytailSkills {
            XCTAssertNoThrow(try PhoneSkill(name: name, instructions: PhoneAddons.body(try bundled(name))))
        }
    }

    func testBodyWithoutFrontMatterIsUnchanged() {
        XCTAssertEqual(PhoneAddons.body("Just text"), "Just text")
    }

    func testOnlyPonytailRunsOnPhone() {
        XCTAssertEqual(PhoneAddons.catalog.filter(\.onPhone).map(\.id), ["ponytail"])
    }

    func testAddonInstructionsReachThePrompt() async throws {
        var seen = ""
        _ = try await PhoneAgent.run(question: "hi", skills: [], tools: [], instructions: "PONYTAIL", model: { prompt in seen = prompt; return "ok" }, execute: { _ in "" })
        XCTAssertTrue(seen.contains("<add-on>\nPONYTAIL\n</add-on>"))
        XCTAssertTrue(seen.hasSuffix("User task: hi"))
    }
}
