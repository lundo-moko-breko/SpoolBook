import XCTest
@testable import SpoolBook

final class LabelMemoryTests: XCTestCase {
    private func r(_ lines: String...) -> Reading { Reading(codes: [], lines: lines) }
    private func t(_ s: Double) -> Date { Date(timeIntervalSince1970: s) }

    func testTwoPartReadingsGiveTheWholeLabelInOrder() {
        var m = LabelMemory()
        m.add(r("ANYCUBIC", "AHPLCY-107", "Printing Temp", "190-230ºC", "Color"), now: t(1))
        m.add(r("PLA", "1 kg", "190-230ºC", "Color", "Cyan"), now: t(1.4))
        let lines = m.merged(now: t(1.5)).lines
        XCTAssertEqual(Set(lines), ["ANYCUBIC", "AHPLCY-107", "PLA", "1 kg", "Printing Temp", "190-230ºC", "Color", "Cyan"])
        XCTAssertEqual(lines.count, 8)
        XCTAssertEqual(lines[lines.firstIndex(of: "Color")! + 1], "Cyan")
    }

    func testAnotherLabelNeverMixesIn() {
        var m = LabelMemory()
        m.add(r("SUNLU", "PETG", "Color", "Black"), now: t(1))
        m.add(r("ANYCUBIC", "PLA", "Cyan"), now: t(1.1))
        XCTAssertEqual(m.merged(now: t(1.2)).lines, ["ANYCUBIC", "PLA", "Cyan"])
    }

    func testOldReadingsAreForgottenButAStillOneCounts() {
        var m = LabelMemory()
        m.add(r("Color", "Cyan"), now: t(1))
        XCTAssertEqual(m.merged(now: t(60)).lines, ["Color", "Cyan"])
        m.add(r(), now: t(60))
        XCTAssertEqual(m.merged(now: t(60.1)).lines, ["Color", "Cyan"])
        XCTAssertTrue(m.merged(now: t(61.6)).lines.isEmpty)
    }

    func testAMisreadLetterIsReplacedByTheNewestReading() {
        XCTAssertEqual(LabelMemory.merge(r("Color", "Cvan"), r("Color", "Cyan")).lines, ["Color", "Cyan"])
        XCTAssertFalse(LabelMemory.same("190-230", "180-230"))
    }
}
