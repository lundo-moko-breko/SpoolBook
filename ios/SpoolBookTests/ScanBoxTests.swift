import XCTest
@testable import SpoolBook

final class ScanBoxTests: XCTestCase {

    func testUprightSizeHandlesAllRotations() {
        XCTAssertEqual(ScanBox.uprightSize(frameWidth: 1280, frameHeight: 720, rotationDegrees: 0), CGSize(width: 1280, height: 720))
        XCTAssertEqual(ScanBox.uprightSize(frameWidth: 1280, frameHeight: 720, rotationDegrees: 90), CGSize(width: 720, height: 1280))
        XCTAssertEqual(ScanBox.uprightSize(frameWidth: 1280, frameHeight: 720, rotationDegrees: 180), CGSize(width: 1280, height: 720))
        XCTAssertEqual(ScanBox.uprightSize(frameWidth: 1280, frameHeight: 720, rotationDegrees: 270), CGSize(width: 720, height: 1280))
    }

    func testWiderFrameCenterCropsHorizontally() {
        let viewBox = CGRect(x: 40, y: 80, width: 320, height: 240)
        let imgBox = ScanBox.imageBoxRect(
            frameWidth: 1280,
            frameHeight: 720,
            rotationDegrees: 0,
            viewWidth: 400,
            viewHeight: 400,
            boxInView: viewBox
        )
        XCTAssertEqual(imgBox.minX, 352, accuracy: 0.5)
        XCTAssertEqual(imgBox.minY, 144, accuracy: 0.5)
        XCTAssertEqual(imgBox.maxX, 928, accuracy: 0.5)
        XCTAssertEqual(imgBox.maxY, 576, accuracy: 0.5)
    }

    func testTallerFrameCenterCropsVertically() {
        let viewBox = CGRect(x: 0, y: 0, width: 400, height: 280)
        let imgBox = ScanBox.imageBoxRect(
            frameWidth: 1280,
            frameHeight: 720,
            rotationDegrees: 90,
            viewWidth: 400,
            viewHeight: 280,
            boxInView: viewBox
        )
        XCTAssertEqual(imgBox.minX, 0, accuracy: 0.5)
        XCTAssertEqual(imgBox.minY, 388, accuracy: 0.5)
        XCTAssertEqual(imgBox.maxX, 720, accuracy: 0.5)
        XCTAssertEqual(imgBox.maxY, 892, accuracy: 0.5)
    }

    func testCenterInsideAndOutsideEachEdge() {
        let box = CGRect(x: 100, y: 200, width: 400, height: 400)
        XCTAssertTrue(ScanBox.isCenterInside(CGRect(x: 91, y: 390, width: 20, height: 20), in: box))
        XCTAssertTrue(ScanBox.isCenterInside(CGRect(x: 489, y: 390, width: 20, height: 20), in: box))
        XCTAssertTrue(ScanBox.isCenterInside(CGRect(x: 290, y: 191, width: 20, height: 20), in: box))
        XCTAssertTrue(ScanBox.isCenterInside(CGRect(x: 290, y: 589, width: 20, height: 20), in: box))

        XCTAssertFalse(ScanBox.isCenterInside(CGRect(x: 89, y: 390, width: 20, height: 20), in: box))
        XCTAssertFalse(ScanBox.isCenterInside(CGRect(x: 491, y: 390, width: 20, height: 20), in: box))
        XCTAssertFalse(ScanBox.isCenterInside(CGRect(x: 290, y: 189, width: 20, height: 20), in: box))
        XCTAssertFalse(ScanBox.isCenterInside(CGRect(x: 290, y: 591, width: 20, height: 20), in: box))
    }

    func testPrefersCodeClosestToMiddle() {
        let box = CGRect(x: 0, y: 0, width: 1000, height: 1000)
        let candidates: [(String, CGRect)] = [
            ("corner", CGRect(x: 10, y: 10, width: 40, height: 40)),
            ("middle", CGRect(x: 480, y: 480, width: 40, height: 40)),
            ("outside", CGRect(x: 1100, y: 480, width: 100, height: 40)),
            ("mid-edge", CGRect(x: 200, y: 480, width: 40, height: 40)),
        ]
        let picked = ScanBox.selectInsideSorted(candidates, in: box, bounds: { $0.1 }).map(\.0)
        XCTAssertEqual(picked, ["middle", "mid-edge", "corner"])
    }

    func testUsableRectAvoidsFoldDivision() {
        let bounds = CGRect(x: 0, y: 0, width: 951, height: 669)
        let verticalFold = CGRect(x: 465, y: 0, width: 21, height: 669)
        let usable = ScanBox.usableRectAvoidingDivisions(in: bounds, divisions: [verticalFold])
        XCTAssertFalse(usable.intersects(verticalFold))
        XCTAssertGreaterThan(usable.width, 400)
    }
}
