import XCTest
@testable import CompanionCore

final class AppAppearanceTests: XCTestCase {
    func testNewAndInvalidPreferencesDefaultToLight() {
        XCTAssertEqual(AppAppearance.saved(nil), .light)
        XCTAssertEqual(AppAppearance.saved(""), .light)
        XCTAssertEqual(AppAppearance.saved("unknown"), .light)
    }

    func testEveryChoiceRestoresWithoutReplacingSystem() {
        XCTAssertEqual(AppAppearance.allCases, [.light, .dark, .system])
        for appearance in AppAppearance.allCases {
            XCTAssertEqual(AppAppearance.saved(appearance.rawValue), appearance)
        }
    }
}
