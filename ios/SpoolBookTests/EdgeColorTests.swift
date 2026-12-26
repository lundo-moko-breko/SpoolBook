import XCTest
@testable import SpoolBook

final class EdgeColorTests: XCTestCase {
    func testReadsSolidColorsOnly() {
        XCTAssertEqual(EdgeColor(css: "rgb(0, 0, 0)")?.isDark, true)
        XCTAssertEqual(EdgeColor(css: "rgb(246, 243, 236)")?.isDark, false)
        XCTAssertEqual(EdgeColor(css: "rgba(255, 255, 255, 1)")?.r, 1)
        for bad in [nil, "", "rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0.5)", "rgb(300, 0, 0)", "rgb(1, 2)", "red"] {
            XCTAssertNil(EdgeColor(css: bad), bad ?? "nil")
        }
    }
}
