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

    func testClassifyCertMismatchOnlyWhenNoUnreachableAddressesAndKeepsAutoRetry() {
        let allRefused = [
            AddressProbeResult(address: "\(https)192.168.1.42", state: .certMismatch(detail: "CA mismatch")),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: allRefused), .certMismatch)
        let copy = ConnectionModel.copy(for: .certMismatch)
        XCTAssertTrue(copy.allowAutoRetry)
        XCTAssertTrue(copy.title.contains("paired with"))
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 0, reason: .certMismatch), 30)
        XCTAssertEqual(ConnectionModel.retryDelaySeconds(attempt: 3, reason: .certMismatch), 30)
    }

    func testClassifyOneRefusedAndOneTimedOutUsesNormalCantReachWithOtherNetworkNote() {
        let r = [
            AddressProbeResult(address: "\(https)hub.local", state: .timedOut),
            AddressProbeResult(address: "\(https)192.168.1.42", state: .certMismatch(detail: "CA mismatch")),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: r), .noAnswer)
        let note = ConnectionModel.otherNetworkCertNote(results: r, reason: .noAnswer)
        XCTAssertEqual(
            note,
            "Another device answered at 192.168.1.42. That's normal on a different network."
        )

        let dnsAndRefused = [
            AddressProbeResult(address: "\(https)hub.local", state: .dnsNotFound),
            AddressProbeResult(address: "\(https)192.168.1.42", state: .certMismatch(detail: "CA mismatch")),
        ]
        XCTAssertEqual(ConnectionModel.classify(results: dnsAndRefused), .dnsNotFoundWithIp)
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

    func testProbeUpdateGuardDropsStaleGenerations() {
        let guardObj = ProbeUpdateGuard()
        let gen1 = guardObj.beginNext()
        XCTAssertTrue(guardObj.shouldAccept(generation: gen1, isCancelled: false))
        XCTAssertFalse(guardObj.shouldAccept(generation: gen1, isCancelled: true))

        let gen2 = guardObj.beginNext()
        XCTAssertFalse(guardObj.shouldAccept(generation: gen1, isCancelled: false))
        XCTAssertTrue(guardObj.shouldAccept(generation: gen2, isCancelled: false))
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
        var failSave = false
        var failReadLegacy = false

        func readResult(serverId: String) -> TokenReadResult {
            if let v = byId[serverId] { return .found(v) }
            return .notFound
        }

        @discardableResult
        func save(_ token: String, serverId: String) -> Bool {
            if failSave { return false }
            byId[serverId] = token
            return true
        }

        func clear(serverId: String) { byId.removeValue(forKey: serverId) }

        func readLegacyResult() -> TokenReadResult {
            if failReadLegacy { return .error }
            if let v = legacy { return .found(v) }
            return .notFound
        }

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
        XCTAssertEqual(tokens.readResult(serverId: "srv-1"), .found("secret-pairing-token"))

        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        XCTAssertNil(kv.stringArray(forKey: ServerStoreEngine.legacyKeyAddresses))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin))
        XCTAssertEqual(tokens.readLegacyResult(), .notFound)
    }

    func testMigrateKeepsAllLegacyKeysWhenTokenSaveFailsAndRetriesLater() {
        let kv = MemoryKV()
        kv.strings[ServerStoreEngine.legacyKeyOrigin] = "\(https)hub.local"
        kv.strings[ServerStoreEngine.legacyKeyCAPin] = "deadbeef1234"
        let tokens = MemoryTokens()
        tokens.legacy = "secret-pairing-token"
        tokens.failSave = true

        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { "srv-1" }
        engine.migrateIfNeeded()

        XCTAssertEqual(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin), "\(https)hub.local")
        XCTAssertEqual(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin), "deadbeef1234")
        XCTAssertEqual(tokens.readLegacyResult(), .found("secret-pairing-token"))
        XCTAssertEqual(engine.readActiveToken(), "secret-pairing-token")

        tokens.failSave = false
        engine.migrateIfNeeded()
        XCTAssertEqual(engine.activeServerId, "srv-1")
        XCTAssertEqual(engine.readActiveToken(), "secret-pairing-token")
        XCTAssertEqual(tokens.readResult(serverId: "srv-1"), .found("secret-pairing-token"))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin))
        XCTAssertEqual(tokens.readLegacyResult(), .notFound)
    }

    func testMigrateKeepsAllLegacyKeysWhenLegacyTokenReadFails() {
        let kv = MemoryKV()
        kv.strings[ServerStoreEngine.legacyKeyOrigin] = "\(https)hub.local"
        kv.strings[ServerStoreEngine.legacyKeyCAPin] = "deadbeef1234"
        let tokens = MemoryTokens()
        tokens.legacy = "secret-pairing-token"
        tokens.failReadLegacy = true

        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { "srv-1" }
        engine.migrateIfNeeded()

        XCTAssertEqual(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin), "\(https)hub.local")
        XCTAssertEqual(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin), "deadbeef1234")
        XCTAssertEqual(tokens.legacy, "secret-pairing-token")

        tokens.failReadLegacy = false
        engine.migrateIfNeeded()
        XCTAssertEqual(engine.activeServerId, "srv-1")
        XCTAssertEqual(engine.readActiveToken(), "secret-pairing-token")
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin))
        XCTAssertEqual(tokens.readLegacyResult(), .notFound)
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
        XCTAssertEqual(tokens.readResult(serverId: "srv-interrupted"), .found("tok-1"))
        XCTAssertEqual(engine.activeServer()?.pinnedCA, "cafebabe")
        XCTAssertEqual(engine.activeServer()?.addresses, ["\(https)hub.local"])
        XCTAssertEqual(tokens.readLegacyResult(), .notFound)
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
        XCTAssertEqual(tokens.readResult(serverId: "srv-partial"), .found("tok-2"))
        XCTAssertEqual(engine.activeServer()?.pinnedCA, "feedface")
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyCAPin))
        XCTAssertEqual(tokens.readLegacyResult(), .notFound)
    }

    /// The old version's data, with a keychain that can't be read yet.
    private func unreadableLegacy() -> (MemoryKV, MemoryTokens, ServerStoreEngine) {
        let kv = MemoryKV()
        kv.strings[ServerStoreEngine.legacyKeyOrigin] = "\(https)hub.local"
        kv.strings[ServerStoreEngine.legacyKeyCAPin] = "oldca"
        let tokens = MemoryTokens()
        tokens.legacy = "old-token"
        tokens.failReadLegacy = true
        var n = 0
        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { n += 1; return "srv-\(n)" }
        engine.migrateIfNeeded()
        return (kv, tokens, engine)
    }

    func testUnreadableTokenStillKnowsTheHub() {
        let (_, _, engine) = unreadableLegacy()
        XCTAssertEqual(engine.activeServer()?.addresses, ["\(https)hub.local"])
        XCTAssertEqual(engine.activeServer()?.pinnedCA, "oldca")
    }

    func testUnfinishedMigrationNeverOverwritesANewerToken() {
        let (_, tokens, engine) = unreadableLegacy()
        tokens.save("newer-token", serverId: "srv-1")
        tokens.failReadLegacy = false
        engine.migrateIfNeeded()
        XCTAssertEqual(engine.readActiveToken(), "newer-token")
        XCTAssertEqual(tokens.readLegacyResult(), .notFound)
    }

    func testResetDuringUnfinishedMigrationDoesNotBringTheOldHubBack() {
        let (kv, tokens, engine) = unreadableLegacy()
        engine.removeServer(id: "srv-1")
        tokens.failReadLegacy = false
        engine.migrateIfNeeded()
        XCTAssertNil(engine.activeServer())
        XCTAssertNil(kv.string(forKey: ServerStoreEngine.legacyKeyOrigin))
        engine.beginNewServer(origin: "\(https)other.local")
        engine.migrateIfNeeded()
        XCTAssertNil(engine.activeServer()?.pinnedCA)
        XCTAssertNil(engine.readActiveToken())
    }

    func testOnlyTheFirstCAIsPinned() {
        let engine = ServerStoreEngine(kv: MemoryKV(), tokens: MemoryTokens()) { "srv-1" }
        XCTAssertFalse(engine.pinIfAbsent("aa"))
        engine.beginNewServer(origin: "\(https)hub.local")
        XCTAssertTrue(engine.pinIfAbsent("aa"))
        XCTAssertTrue(engine.pinIfAbsent("aa"))
        XCTAssertFalse(engine.pinIfAbsent("bb"))
        XCTAssertEqual(engine.activeServer()?.pinnedCA, "aa")
    }

    func testConcurrentUpdatesToPinAndAddressesDoNotLoseEitherWrite() {
        let kv = MemoryKV()
        let tokens = MemoryTokens()
        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { "srv-race" }
        engine.beginNewServer(origin: "\(https)hub.local")

        DispatchQueue.concurrentPerform(iterations: 8) { idx in
            if idx % 2 == 0 {
                for _ in 0..<50 {
                    engine.updateActive { var r = $0; r.pinnedCA = "pinned-ca-fp"; return r }
                }
            } else {
                let bucket = idx / 2
                for i in 0..<50 {
                    let addr = "\(https)10.0.\(bucket).\(i):8443"
                    engine.updateActive {
                        var r = $0
                        if !r.addresses.contains(addr) { r.addresses.append(addr) }
                        return r
                    }
                }
            }
        }

        let active = engine.activeServer()
        XCTAssertNotNil(active)
        XCTAssertEqual(active?.pinnedCA, "pinned-ca-fp")
        XCTAssertEqual(active?.addresses.count, 201)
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
        XCTAssertEqual(tokens.readResult(serverId: "srv-work"), .notFound)
        XCTAssertEqual(tokens.readResult(serverId: "srv-home"), .found("tok-home"))
        XCTAssertEqual(engine.activeServerId, "srv-home")
    }

    // ---- Part B: Address classification, validation, pair link &ca=, learned/removed, head start ----

    func testClassifyAddressKindIdentifiesNameHomeNetworkAndTailscale() {
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)spoolbook.local"), .name)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)hub.example.org:8443"), .name)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)192.168.1.42:8443"), .homeNetwork)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)10.0.0.5:8443"), .homeNetwork)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)my-mac.tail1234.ts.net:8443"), .tailscale)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)100.64.0.1:8443"), .tailscale)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)100.127.255.254:8443"), .tailscale)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)[fd7a:115c:a1e0::1]:8443"), .tailscale)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)100.63.255.254:8443"), .homeNetwork)
        XCTAssertEqual(ConnectionModel.classifyAddressKind("\(https)100.128.0.1:8443"), .homeNetwork)
    }

    func testValidateUserAddressAcceptsValidAndRejectsUnsafeInputs() {
        let http = "http" + "://"
        XCTAssertEqual(try? ConnectionModel.validateUserAddress("hub.local:8443").get(), "\(https)hub.local:8443")
        XCTAssertEqual(try? ConnectionModel.validateUserAddress("\(https)192.168.1.42:8443/").get(), "\(https)192.168.1.42:8443")
        XCTAssertEqual(try? ConnectionModel.validateUserAddress("\(https)HUB.LOCAL:443").get(), "\(https)hub.local")
        XCTAssertEqual(
            try? ConnectionModel.validateUserAddress("\(https)[fd7a:115c:a1e0::1]:8443").get(),
            "\(https)[fd7a:115c:a1e0::1]:8443"
        )

        let rejected = [
            "",
            "\(http)hub.local:8443",
            "ftp" + "://hub.local",
            "\(https)user@hub.local:8443",
            "\(https)hub.local:8443/pair",
            "\(https)hub.local:8443?a=1",
            "\(https)hub.local:8443#frag",
            "\(https)*.local:8443",
            "localhost:8443",
            "foo.localhost:8443",
            "127.0.0.1:8443",
            "127.0.1.1:8443",
            "[::1]:8443",
            "0.0.0.0:8443",
            "[::]:8443",
            "hub .local:8443",
        ]
        for bad in rejected {
            if case .success(let val) = ConnectionModel.validateUserAddress(bad) {
                XCTFail("Expected '\(bad)' to be rejected, got \(val)")
            }
        }
    }

    func testParsePairURLValidatesCaPrefixAndUnsafeHosts() {
        let caHex = "0123456789abcdef0123456789abcdef"
        let sample = "\(https)hub.local:8443/pair#tok123&alt=192.168.1.10:8443,100.64.0.1:8443&ca=\(caHex)"
        let parsed = HubAddresses.parsePairURL(sample)
        XCTAssertEqual(parsed?.url.absoluteString, sample)
        XCTAssertEqual(parsed?.alt, ["192.168.1.10:8443", "100.64.0.1:8443"])
        XCTAssertEqual(parsed?.caPrefix, caHex)

        let legacy = "\(https)hub.local:8443/pair#tok123&alt=192.168.1.10:8443"
        let parsedLegacy = HubAddresses.parsePairURL(legacy)
        XCTAssertEqual(parsedLegacy?.url.absoluteString, legacy)
        XCTAssertNil(parsedLegacy?.caPrefix)

        XCTAssertNil(HubAddresses.parsePairURL("\(https)hub.local:8443/pair#tok123&ca=not-hex"))
        XCTAssertNil(HubAddresses.parsePairURL("\(https)user@hub.local/pair#tok123"))
        XCTAssertNil(HubAddresses.parsePairURL("\(https)localhost:8443/pair#tok123"))
        XCTAssertNil(HubAddresses.parsePairURL("\(https)127.0.0.1:8443/pair#tok123"))
        let http = "http" + "://"
        XCTAssertNil(HubAddresses.parsePairURL("\(http)hub.local/pair#tok123"))
        XCTAssertNil(HubAddresses.parsePairURL("\(https)hub.local/other#tok123"))
        XCTAssertNil(HubAddresses.parsePairURL("\(https)hub.local/pair"))

        XCTAssertTrue(HubTrust.matchesCAPrefix(fingerprint: "\(caHex)deadbeef", expectedPrefix: caHex))
        XCTAssertFalse(HubTrust.matchesCAPrefix(fingerprint: "ffffffffffffffffffffffffffffffff", expectedPrefix: caHex))
        XCTAssertTrue(HubTrust.matchesCAPrefix(fingerprint: "ffffffff", expectedPrefix: nil))
    }

    func testLearnedAddressesAppendWithoutReorderingAndSkipRemoved() {
        let base = ["\(https)192.168.1.20:8443", "\(https)hub.local:8443"]
        let removed: Set<String> = ["\(https)10.0.0.9:8443"]
        let merged = HubAddresses.mergeLearned(
            existing: base,
            removed: removed,
            learned: ["hub.local:8443", "10.0.0.9:8443", "100.64.0.5:8443"]
        )
        XCTAssertEqual(merged, ["\(https)192.168.1.20:8443", "\(https)hub.local:8443", "\(https)100.64.0.5:8443"])

        let (afterManual, removedAfterManual) = HubAddresses.addManual(
            existing: merged,
            removed: removed,
            address: "\(https)10.0.0.9:8443"
        )
        XCTAssertTrue(afterManual.contains("\(https)10.0.0.9:8443"))
        XCTAssertFalse(removedAfterManual.contains("\(https)10.0.0.9:8443"))

        let (afterRemove, removedAfter) = HubAddresses.removeAddress(
            existing: ["\(https)a.local", "\(https)b.local"],
            removed: [],
            address: "\(https)a.local"
        )
        XCTAssertEqual(afterRemove, ["\(https)b.local"])
        XCTAssertEqual(removedAfter, ["\(https)a.local"])

        let (stillOne, _) = HubAddresses.removeAddress(
            existing: afterRemove,
            removed: removedAfter,
            address: "\(https)b.local"
        )
        XCTAssertEqual(stillOne, ["\(https)b.local"])

        XCTAssertEqual(
            HubAddresses.reorderAddresses(["\(https)a.local", "\(https)b.local"], fromIndex: 0, toIndex: 1),
            ["\(https)b.local", "\(https)a.local"]
        )
    }

    func testLearnedAddressesLeaveRoomForTypedOnes() {
        let learned = HubAddresses.mergeLearned(existing: [], removed: [], learned: (1...20).map { "h\($0).local" })
        XCTAssertEqual(learned.count, HubAddresses.maxLearned)
        let (typed, _) = HubAddresses.addManual(existing: learned, removed: [], address: "\(https)mine.ts.net")
        XCTAssertEqual(typed.last, "\(https)mine.ts.net")
        // A longer list the person made is never cut by learning.
        let full = (1...12).map { "\(https)m\($0).local" }
        XCTAssertEqual(HubAddresses.mergeLearned(existing: full, removed: [], learned: ["new.local"]), full)
    }

    func testProbeAllWithRunnerGivesPrimaryHeadStartAndLaunchesRestOnFastFailure() async {
        let primary = "\(https)primary.local:8443"
        let secondary = "\(https)192.168.1.20:8443"

        // 1) Primary answers quickly within head start -> wins without starting secondary.
        actor Recorder {
            var started: [String] = []
            func add(_ s: String) { started.append(s) }
        }
        let rec1 = Recorder()
        let summary1 = await HubProbe.probeAllWithRunner(
            [primary, secondary],
            primaryHeadStart: 0.3
        ) { base in
            await rec1.add(base)
            try? await Task.sleep(nanoseconds: 20_000_000)
            return AddressProbeResult(address: base, state: .answered(name: "Hub", urls: [], paired: true))
        }
        let started1 = await rec1.started
        XCTAssertEqual(summary1.winner, primary)
        XCTAssertEqual(started1, [primary])

        // 2) Primary fails fast -> secondary launches immediately without waiting full head start.
        let t2 = Date()
        let summary2 = await HubProbe.probeAllWithRunner(
            [primary, secondary],
            primaryHeadStart: 2.0
        ) { base in
            if base == primary {
                return AddressProbeResult(address: base, state: .dnsNotFound)
            }
            try? await Task.sleep(nanoseconds: 20_000_000)
            return AddressProbeResult(address: base, state: .answered(name: "Hub", urls: [], paired: true))
        }
        let elapsed2 = Date().timeIntervalSince(t2)
        XCTAssertEqual(summary2.winner, secondary)
        XCTAssertLessThan(elapsed2, 0.5)

        // 3) Primary hangs -> secondary launches after head start and wins.
        let t3 = Date()
        let summary3 = await HubProbe.probeAllWithRunner(
            [primary, secondary],
            primaryHeadStart: 0.12
        ) { base in
            if base == primary {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                return AddressProbeResult(address: base, state: .timedOut)
            }
            try? await Task.sleep(nanoseconds: 20_000_000)
            return AddressProbeResult(address: base, state: .answered(name: "Hub", urls: [], paired: true))
        }
        let elapsed3 = Date().timeIntervalSince(t3)
        XCTAssertEqual(summary3.winner, secondary)
        XCTAssertGreaterThanOrEqual(elapsed3, 0.1)
        XCTAssertLessThan(elapsed3, 0.8)
    }

    // ---- Part C: Multi-server switching, rename, and mid-probe credential isolation ----

    func testSwitchRenameAndRemoveFallbackPreservePerServerIsolation() {
        let kv = MemoryKV()
        let tokens = MemoryTokens()
        var ids = ["srv-a", "srv-b", "srv-c"]
        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { ids.removeFirst() }

        let a = engine.beginNewServer(origin: "\(https)a.local:8443")
        engine.saveToken("tok-a", serverId: a.id)
        engine.updateServer(id: a.id) { var r = $0; r.name = "Home"; r.pinnedCA = "ca-a"; return r }

        let b = engine.beginNewServer(origin: "\(https)b.local:8443")
        engine.saveToken("tok-b", serverId: b.id)
        engine.updateServer(id: b.id) { var r = $0; r.name = "Shop"; r.pinnedCA = "ca-b"; return r }

        let c = engine.beginNewServer(origin: "\(https)c.local:8443")
        engine.saveToken("tok-c", serverId: c.id)

        XCTAssertEqual(engine.activeServerId, "srv-c")
        XCTAssertNotNil(engine.switchServer(id: "srv-a"))
        XCTAssertEqual(engine.activeServerId, "srv-a")

        engine.renameServer(id: "srv-b", name: "  Garage  ")
        XCTAssertEqual(engine.server(id: "srv-b")?.name, "Garage")
        XCTAssertEqual(engine.server(id: "srv-a")?.name, "Home")

        // Remove active server A -> falls back to next remaining (B)
        engine.removeServer(id: "srv-a")
        XCTAssertEqual(engine.activeServerId, "srv-b")
        XCTAssertNil(engine.readToken(serverId: "srv-a"))
        XCTAssertEqual(engine.readToken(serverId: "srv-b"), "tok-b")
        XCTAssertEqual(engine.server(id: "srv-b")?.pinnedCA, "ca-b")

        // Remove non-active C -> B stays active
        engine.removeServer(id: "srv-c")
        XCTAssertEqual(engine.activeServerId, "srv-b")
        XCTAssertEqual(engine.servers().count, 1)

        // Remove last server B -> no active server
        engine.removeServer(id: "srv-b")
        XCTAssertNil(engine.activeServerId)
        XCTAssertTrue(engine.servers().isEmpty)
    }

    func testSwitchingMidProbeNeverMixesTokensOrPins() {
        let kv = MemoryKV()
        let tokens = MemoryTokens()
        var ids = ["srv-a", "srv-b"]
        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { ids.removeFirst() }

        let a = engine.beginNewServer(origin: "\(https)alpha.local:8443")
        engine.saveToken("secret-alpha", serverId: a.id)
        engine.updateServer(id: a.id) { var r = $0; r.pinnedCA = "ca-alpha"; return r }

        let b = engine.beginNewServer(origin: "\(https)beta.local:8443")
        engine.saveToken("secret-beta", serverId: b.id)
        engine.updateServer(id: b.id) { var r = $0; r.pinnedCA = "ca-beta"; return r }

        // Start a probe against server A and capture its credentials up front.
        engine.switchServer(id: a.id)
        let guardObj = ProbeUpdateGuard()
        let genA = guardObj.beginNext()
        let capturedId = a.id
        let capturedToken = engine.readToken(serverId: capturedId)
        let capturedPin = engine.server(id: capturedId)?.pinnedCA

        // User switches to server B while A's probe is still in flight.
        guardObj.cancelActive()
        engine.switchServer(id: b.id)

        // Stale update from A's probe must be rejected by ProbeUpdateGuard.
        XCTAssertFalse(guardObj.shouldAccept(generation: genA, isCancelled: false))

        // Captured credentials stay bound to A and never turn into B's token/pin.
        XCTAssertEqual(capturedToken, "secret-alpha")
        XCTAssertEqual(capturedPin, "ca-alpha")
        XCTAssertNotEqual(capturedToken, engine.readToken(serverId: b.id))
        XCTAssertNotEqual(capturedPin, engine.server(id: b.id)?.pinnedCA)

        // A late saveToken bound to A's WebView must only update A, never overwrite B.
        engine.saveToken("rotated-alpha", serverId: capturedId)
        XCTAssertEqual(engine.readToken(serverId: a.id), "rotated-alpha")
        XCTAssertEqual(engine.readToken(serverId: b.id), "secret-beta")

        // After removal of A, a late saveToken bound to A is rejected.
        engine.removeServer(id: a.id)
        XCTAssertFalse(engine.saveToken("ghost-alpha", serverId: a.id))
        XCTAssertEqual(engine.readToken(serverId: b.id), "secret-beta")
    }

    func testUnfinishedMigrationDoesNotLeakLegacyTokenToNewServer() {
        let (_, tokens, engine) = unreadableLegacy()
        tokens.failReadLegacy = false
        // srv-1 is the migrating server and may read legacy token.
        XCTAssertEqual(engine.readToken(serverId: "srv-1"), "old-token")
        XCTAssertEqual(engine.readActiveToken(), "old-token")

        // User adds a brand new server B while migration is still unfinished.
        let b = engine.beginNewServer(origin: "\(https)new-hub.local:8443")
        XCTAssertEqual(engine.activeServerId, b.id)

        // B must NEVER read the old server's legacy token.
        XCTAssertNil(engine.readToken(serverId: b.id))
        XCTAssertNil(engine.readActiveToken())
        // srv-1 still falls back to legacy token until migration completes.
        XCTAssertEqual(engine.readToken(serverId: "srv-1"), "old-token")
        XCTAssertEqual(tokens.readLegacyResult(), .found("old-token"))
    }

    func testMergeDuplicateByCAKeepsOldNameOrderMovesTokenAndAppendsNewAddresses() {
        let kv = MemoryKV()
        let tokens = MemoryTokens()
        var ids = ["srv-old", "srv-new"]
        let engine = ServerStoreEngine(kv: kv, tokens: tokens) { ids.removeFirst() }

        let old = engine.beginNewServer(origin: "\(https)old-1.local:8443", alt: ["192.168.1.10:8443"])
        engine.renameServer(id: old.id, name: "Home Workshop")
        engine.saveToken("tok-old", serverId: old.id)
        engine.updateServer(id: old.id) { var r = $0; r.pinnedCA = "abcdef0123456789"; return r }

        let newer = engine.beginNewServer(origin: "\(https)100.64.0.9:8443", alt: ["192.168.1.10:8443"])
        engine.saveToken("tok-new", serverId: newer.id)
        engine.updateServer(id: newer.id) { var r = $0; r.pinnedCA = "abcdef0123456789"; return r }

        let keptId = engine.mergeDuplicateByCA(serverId: newer.id, fingerprint: "ABCDEF0123456789")
        XCTAssertEqual(keptId, old.id)
        XCTAssertEqual(engine.activeServerId, old.id)
        XCTAssertEqual(engine.servers().count, 1)

        let merged = engine.server(id: old.id)
        XCTAssertEqual(merged?.name, "Home Workshop")
        XCTAssertEqual(merged?.addresses, [
            "\(https)old-1.local:8443",
            "\(https)192.168.1.10:8443",
            "\(https)100.64.0.9:8443",
        ])
        XCTAssertEqual(engine.readToken(serverId: old.id), "tok-new")
        XCTAssertNil(engine.readToken(serverId: newer.id))
    }
}
