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

    func testPonytailAndUISkillsRunOnPhone() {
        XCTAssertEqual(PhoneAddons.catalog.filter(\.onPhone).map(\.id), ["ponytail", "ui-skills"])
    }

    /// Every bundled UI skill fits a phone skill and passes the phone's own safety check.
    func testEveryUISkillIsAValidSafePhoneSkill() throws {
        let addons = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Addons/ui-skills/skills")
        let folders = try FileManager.default.contentsOfDirectory(atPath: addons.path).filter { !$0.hasPrefix(".") }.sorted()
        XCTAssertEqual(folders, PhoneAddons.uiSkills)
        for name in PhoneAddons.uiSkills {
            let root = addons.appendingPathComponent(name)
            let main = try String(contentsOf: root.appendingPathComponent("SKILL.md"), encoding: .utf8)
            XCTAssertTrue(main.contains("\nname: \(name)\n"), name)
            var files: [String: String] = [:]
            for case let item as URL in FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)! where item.pathExtension == "md" && item.lastPathComponent != "SKILL.md" {
                files[String(item.standardizedFileURL.path.dropFirst(root.standardizedFileURL.path.count + 1))] = try String(contentsOf: item, encoding: .utf8)
            }
            let skill = try PhoneSkill(name: name, instructions: PhoneAddons.body(main), files: files)
            XCTAssertEqual(PhoneSkillSafety.check(skill), [], name)
        }
        for name in PhoneAddons.ponytailSkills + ["ponytail"] {
            XCTAssertEqual(PhoneSkillSafety.check(try PhoneSkill(name: name, instructions: PhoneAddons.body(try bundled(name)))), [], name)
        }
    }

    func testAddonInstructionsReachThePrompt() async throws {
        var seen = ""
        _ = try await PhoneAgent.run(question: "hi", skills: [], tools: [], instructions: "PONYTAIL", model: { prompt in seen = prompt; return "ok" }, execute: { _ in "" })
        XCTAssertTrue(seen.contains("<add-on>\nPONYTAIL\n</add-on>"))
        XCTAssertTrue(seen.hasSuffix("User task: hi"))
    }
}
