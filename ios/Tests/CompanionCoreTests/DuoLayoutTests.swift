import XCTest
@testable import CompanionCore

final class DuoLayoutTests: XCTestCase {
    func testSideStatusSpaceIsUsedWithoutNarrowingTheOutsideChat() {
        let outside = DuoLayout(width: 382, height: 644, trailingInset: 84)
        XCTAssertTrue(outside.showsRail)
        XCTAssertEqual(outside.sideInset, 84)
        XCTAssertFalse(outside.showsSplit)
        XCTAssertFalse(DuoLayout(width: 382, height: 644, trailingInset: 59).showsRail)
        XCTAssertTrue(DuoLayout(width: 867, height: 635, trailingInset: 84).showsSplit)
    }

    func testCompactAndWideWindows() {
        XCTAssertFalse(DuoLayout(width: 430, height: 932).showsRail)
        XCTAssertFalse(DuoLayout(width: 599, height: 800).showsRail)
        XCTAssertTrue(DuoLayout(width: 600, height: 800).showsRail)
        XCTAssertFalse(DuoLayout(width: 849, height: 700).showsSplit)
        XCTAssertTrue(DuoLayout(width: 850, height: 700).showsSplit)
        XCTAssertFalse(DuoLayout(width: 1024, height: 1366).showsSplit)
        XCTAssertFalse(DuoLayout(width: 932, height: 430).showsSplit)
        XCTAssertFalse(DuoLayout(width: 932, height: 430).showsRail)
    }
}
