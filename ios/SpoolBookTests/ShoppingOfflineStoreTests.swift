import XCTest
@testable import SpoolBook

final class ShoppingOfflineStoreTests: XCTestCase {
    private var tmpDir: URL!
    private var store: ShoppingOfflineStore!

    override func setUp() {
        super.setUp()
        tmpDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("spoolbook_offline_test_\(UUID().uuidString)", isDirectory: true)
        store = ShoppingOfflineStore(baseDir: tmpDir)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: tmpDir)
        super.tearDown()
    }

    func testSeparatesCopiesPerServer() {
        XCTAssertTrue(store.saveCopy(
            serverId: "server-a",
            expectedOrigin: "https://a.local:8443",
            sourceOrigin: "https://a.local:8443",
            isMainFrame: true,
            json: "{\"version\":1,\"savedAt\":\"2026-12-24T12:00:00Z\"}"
        ))
        XCTAssertTrue(store.saveCopy(
            serverId: "server-b",
            expectedOrigin: "https://b.local:8443",
            sourceOrigin: "https://b.local:8443",
            isMainFrame: true,
            json: "{\"version\":1,\"savedAt\":\"2026-12-25T12:00:00Z\"}"
        ))
        XCTAssertTrue(store.readCopy(serverId: "server-a")?.contains("2026-12-24") == true)
        XCTAssertTrue(store.readCopy(serverId: "server-b")?.contains("2026-12-25") == true)
    }

    func testRefusesWrongOriginOrSubframe() {
        XCTAssertFalse(store.saveCopy(
            serverId: "server-a",
            expectedOrigin: "https://a.local:8443",
            sourceOrigin: "https://evil.example",
            isMainFrame: true,
            json: "{\"version\":1}"
        ))
        XCTAssertFalse(store.saveCopy(
            serverId: "server-a",
            expectedOrigin: "https://a.local:8443",
            sourceOrigin: "https://a.local:8443",
            isMainFrame: false,
            json: "{\"version\":1}"
        ))
        XCTAssertNil(store.readCopy(serverId: "server-a"))
    }

    func testEnforcesSizeLimit() {
        let oversized = String(repeating: "x", count: ShoppingOfflineStore.maxCopyBytes + 1)
        XCTAssertFalse(store.saveCopy(
            serverId: "server-a",
            expectedOrigin: "https://a.local:8443",
            sourceOrigin: "https://a.local:8443",
            isMainFrame: true,
            json: oversized
        ))
        XCTAssertNil(store.readCopy(serverId: "server-a"))
    }

    func testRestartKeepsQueueAndConfirmRemovesOne() {
        XCTAssertTrue(store.enqueueEntry(serverId: "server-a", entryJson: "{\"entry_id\":\"e1\",\"kind\":\"tick\"}"))
        XCTAssertTrue(store.enqueueEntry(serverId: "server-a", entryJson: "{\"entry_id\":\"e2\",\"kind\":\"qty\"}"))
        // Duplicate entry_id is idempotent
        XCTAssertTrue(store.enqueueEntry(serverId: "server-a", entryJson: "{\"entry_id\":\"e1\",\"kind\":\"tick\"}"))

        let reopened = ShoppingOfflineStore(baseDir: tmpDir)
        XCTAssertEqual(reopened.meta(serverId: "server-a").pendingCount, 2)
        XCTAssertTrue(reopened.confirmEntry(serverId: "server-a", entryId: "e1"))
        XCTAssertEqual(reopened.meta(serverId: "server-a").pendingCount, 1)
        XCTAssertTrue(reopened.readQueue(serverId: "server-a").contains("e2"))
    }

    func testOffSwitchDeletesCopyAndRemoveResetCleanUp() {
        _ = store.saveCopy(
            serverId: "server-a",
            expectedOrigin: "https://a.local:8443",
            sourceOrigin: "https://a.local:8443",
            isMainFrame: true,
            json: "{\"version\":1,\"savedAt\":\"2026-12-24T12:00:00Z\"}"
        )
        _ = store.saveCopy(
            serverId: "server-b",
            expectedOrigin: "https://b.local:8443",
            sourceOrigin: "https://b.local:8443",
            isMainFrame: true,
            json: "{\"version\":1,\"savedAt\":\"2026-12-24T12:00:00Z\"}"
        )
        XCTAssertTrue(store.meta(serverId: "server-a").hasCopy)
        store.setEnabled(serverId: "server-a", enabled: false)
        XCTAssertFalse(store.meta(serverId: "server-a").hasCopy)
        XCTAssertNil(store.readCopy(serverId: "server-a"))
        store.removeServer(serverId: "server-a")
        XCTAssertTrue(store.meta(serverId: "server-b").hasCopy)
        store.resetAll()
        XCTAssertFalse(store.meta(serverId: "server-b").hasCopy)
    }
}
