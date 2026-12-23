import XCTest
@testable import SpoolBook

final class ConnectionModelTests: XCTestCase {
    private let https = "https" + "://"

    // ---- Reason classification ----

    func testClassifyOfflineWhenFlaggedOrAllOffline() {
        let r = [AddressProbeResult(address: "\(https)hub.local", state: .timedOut)]
        XCTAssertEqual(ConnectionModel.classify(results: r, isOffline: true), .offline)

        let allOff = [
            AddressProbeResult(address: "\(https)hub.local", state: .offline),
            AddressProbeResult(address: "\(https)192.168.1.10", state: .offline),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: allOff), .offline)
    }

    func testClassifyLocalNetworkDenied() {
        let r = [AddressProbeResult(address: "\(https)hub.local", state: .timedOut)]
        XCTAssertEqual(ConnectionModel.classify(results: r, localNetworkDenied: true), .localNetworkDenied)

        let perAddr = [AddressProbeResult(address: "\(https)hub.local", state: .localNetworkDenied)]
        XCTAssertEqual(ConnectionModel.classify(results: perAddr), .localNetworkDenied)
    }

    func testClassifyDnsNotFoundWithAndWithoutIp() {
        let dnsOnly = [AddressProbeResult(address: "\(https)hub.local", state: .dnsNotFound)]
        XCTAssertEqual(ConnectionModel.classify(results: dnsOnly), .dnsNotFound)

        let dnsAndIp = [
            AddressProbeResult(address: "\(https)hub.local", state: .dnsNotFound),
            AddressProbeResult(address: "\(https)192.168.1.42:8443", state: .timedOut),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: dnsAndIp), .dnsNotFoundWithIp)
    }

    func testClassifyNoAnswerWhenTimedOutOrRefused() {
        let r = [
            AddressProbeResult(address: "\(https)192.168.1.42", state: .refused),
            AddressProbeResult(address: "\(https)10.0.0.5", state: .timedOut),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: r), .noAnswer)
    }

    func testClassifyCertMismatchBeatsOtherErrorsAndDisablesAutoRetry() {
        let r = [
            AddressProbeResult(address: "\(https)hub.local", state: .dnsNotFound),
            AddressProbeResult(address: "\(https)192.168.1.42", state: .certMismatch(detail: "CA mismatch")),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: r), .certMismatch)
        let copy = ConnectionModel.copy(for: .certMismatch)
        XCTAssertFalse(copy.allowAutoRetry)
        XCTAssertTrue(copy.title.contains("paired with"))
    }

    func testClassifyPhoneRemovedBeatsOtherErrorsAndDisablesAutoRetry() {
        let r = [
            AddressProbeResult(address: "\(https)hub.local", state: .timedOut),
            AddressProbeResult(address: "\(https)192.168.1.42", state: .removed),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: r), .phoneRemoved)
        let copy = ConnectionModel.copy(for: .phoneRemoved)
        XCTAssertFalse(copy.allowAutoRetry)
        XCTAssertTrue(copy.message.localizedCaseInsensitiveContains("pair again"))
    }

    func testRetryBackoffScheduleIs2_5_15_30() {
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 0), 2)
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 1), 5)
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 2), 15)
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 3), 30)
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 10), 30)
    }

    func testFormatDetailsIncludesEveryAddressAndCertDetail() {
        let text = ConnectionModel.formatDetails(
            results: [
                AddressProbeResult(address: "\(https)hub.local", state: .dnsNotFound, detail: "NSURLErrorDomain -1003"),
                AddressProbeResult(address: "\(https)192.168.1.42:8443", state: .timedOut, detail: "NSURLErrorDomain -1001"),
            ],
            certDetail: "CA aabbcc isn't the paired one"
        )
        XCTAssertTrue(text.contains("hub.local: NSURLErrorDomain -1003"))
        XCTAssertTrue(text.contains("192.168.1.42:8443: NSURLErrorDomain -1001"))
        XCTAssertTrue(text.contains("Certificate check: CA aabbcc isn't the paired one"))
    }

    // ---- Per-server storage & crash-safe migration ----

    private final class MemoryKV: KeyValueStore {
        var strings: [String: String] = [:]
        var arrays: [String: [String]] = [:]
        var datas: [String: Data] = [:]

        func string(forKey key: String) -> String? { strings[key] }
        func stringArray(forKey key: String) -> [String]? { arrays[key] }
        func data(forKey key: String) -> Data? { datas[key] }
        func set(_ value: String, forKey key: String) { strings[key] = value }
        func set(_ value: Data, forKey key: String) { datas[key] = value }
        func removeObject(forKey key: String) {
            strings.removeValue(forKey: key)
            arrays.removeValue(forKey: key)
            datas.removeValue(forKey: key)
        }
    }

    private final class MemoryTokens: TokenBackend {
        var byId: [String: String] = [:]
        var legacy: String?

        func read(serverId: String) -> String? { byId[serverId] }
        func save(_ token: String, serverId: String) { byId[serverId] = token }
        func clear(serverId: String) { byId.removeValue(forKey: serverId) }
        func readLegacy() -> String? { legacy }
        func clearLegacy() { legacy = nil }
    }

    func testMigrateLegacySingleServerCleanlyWithoutRepairing() {
        let kv = MemoryKV()
        kv.strings[ServerStoreEngine.legacyKeyOrigin] = "\(https)hub.local"
        kv.arrays[ServerStoreEngine.legacyKeyAddresses] = ["\(https)hub.local", "\(https)192.168.1.10:8443"]
        kv.strings[ServerStoreEngine.legacyKeyCAPin] = "deadbeef1234"
        let tokens = MemoryTokens()
        tokens.legacy = "secret-pairing-token"

        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { "srv-1" }
        engine.migrateIfNeeded()

        let active = engine.activeServer()
        XCTAssertNotNil(active)
        XCTAssertEqual(active?.id, "srv-1")
        XCTAssertEqual(active?.addresses, ["\(https)hub.local", "\(https)192.168.1.10:8443"])
        XCTAssertEqual(active?.pinnedCA, "deadbeef1234")
        XCTAssertEqual(tokens.read(serverId: "srv-1"), "secret-pairing-token")

        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        XCTAssertNil(kv.stringArray(forKey: ServerStoreEngine.legacyKeyAddresses))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin))
        XCTAssertNil(tokens.readLegacy())
    }

    func testMigrateRecoversWhenInterruptedAfterCopyingTokenBeforeSavingServer() {
        let kv = MemoryKV()
        kv.strings[ServerStoreEngine.keyMigratingId] = "srv-interrupted"
        kv.strings[ServerStoreEngine.legacyKeyOrigin] = "\(https)hub.local"
        kv.strings[ServerStoreEngine.legacyKeyCAPin] = "cafebabe"
        let tokens = MemoryTokens()
        tokens.legacy = "tok-1"
        tokens.byId["srv-interrupted"] = "tok-1"

        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { "srv-unused" }
        engine.migrateIfNeeded()

        XCTAssertEqual(engine.servers().count, 1)
        XCTAssertEqual(engine.activeServerId, "srv-interrupted")
        XCTAssertEqual(tokens.read(serverId: "srv-interrupted"), "tok-1")
        XCTAssertEqual(engine.activeServer()?.pinnedCA, "cafebabe")
        XCTAssertEqual(engine.activeServer()?.addresses, ["\(https)hub.local"])
        XCTAssertNil(tokens.readLegacy())
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.keyMigratingId))
    }

    func testMigrateRecoversWhenInterruptedAfterSavingServerBeforeDeletingLegacyKeys() {
        let kv = MemoryKV()
        kv.strings[ServerStoreEngine.legacyKeyOrigin] = "\(https)hub.local"
        kv.strings[ServerStoreEngine.legacyKeyCAPin] = "feedface"
        let partial = ServerRecord(id: "srv-partial", addresses: ["\(https)hub.local"])
        kv.datas[ServerStoreEngine.keyServers] = try? JSONEncoder().encode([partial])
        let tokens = MemoryTokens()
        tokens.legacy = "tok-2"

        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { "srv-new" }
        engine.migrateIfNeeded()

        XCTAssertEqual(engine.servers().count, 1)
        XCTAssertEqual(engine.activeServerId, "srv-partial")
        XCTAssertEqual(tokens.read(serverId: "srv-partial"), "tok-2")
        XCTAssertEqual(engine.activeServer()?.pinnedCA, "feedface")
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin))
        XCTAssertNil(tokens.readLegacy())
    }

    func testMultiServerRecordsStayIsolatedOnRemoval() {
        let kv = MemoryKV()
        let tokens = MemoryTokens()
        var ids = ["srv-home", "srv-work"]
        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { ids.removeFirst() }

        let home = engine.beginNewServer(origin: "\(https)home.local")
        tokens.save("tok-home", serverId: home.id)
        engine.updateActive { var r = $0; r.name = "Home"; r.pinnedCA = "ca-home"; return r }

        let work = engine.beginNewServer(origin: "\(https)work.local")
        tokens.save("tok-work", serverId: work.id)
        engine.updateActive { var r = $0; r.name = "Work"; r.pinnedCA = "ca-work"; return r }

        XCTAssertEqual(engine.servers().count, 2)
        XCTAssertEqual(engine.activeServerId, "srv-work")

        engine.removeServer(id: "srv-work")
        XCTAssertEqual(engine.servers().count, 1)
        XCTAssertNil(tokens.read(serverId: "srv-work"))
        XCTAssertEqual(tokens.read(serverId: "srv-home"), "tok-home")
        XCTAssertEqual(engine.activeServerId, "srv-home")
    }
}
