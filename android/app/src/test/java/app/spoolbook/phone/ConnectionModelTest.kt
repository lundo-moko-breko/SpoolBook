package app.spoolbook.phone

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import javax.net.ssl.SSLHandshakeException

class ConnectionModelTest {
    private val https = "https" + "://"

    // ---- Reason classification ----

    @Test
    fun classifyOfflineWhenFlaggedOrAllOffline() {
        val r = listOf(AddressProbeResult("${https}hub.local", AddressProbeState.TimedOut))
        assertEquals(ConnectionReason.OFFLINE, ConnectionModel.classify(r, isOffline = true))

        val allOff = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.Offline),
            AddressProbeResult("${https}192.168.1.10", AddressProbeState.Offline),
        )
        assertEquals(ConnectionReason.OFFLINE, ConnectionModel.classify(allOff))
    }

    @Test
    fun classifyLocalNetworkDenied() {
        val r = listOf(AddressProbeResult("${https}hub.local", AddressProbeState.TimedOut))
        assertEquals(
            ConnectionReason.LOCAL_NETWORK_DENIED,
            ConnectionModel.classify(r, localNetworkDenied = true),
        )
        val perAddr = listOf(AddressProbeResult("${https}hub.local", AddressProbeState.LocalNetworkDenied))
        assertEquals(ConnectionReason.LOCAL_NETWORK_DENIED, ConnectionModel.classify(perAddr))
    }

    @Test
    fun classifyDnsNotFoundWithAndWithoutIp() {
        val dnsOnly = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.DnsNotFound),
        )
        assertEquals(ConnectionReason.DNS_NOT_FOUND, ConnectionModel.classify(dnsOnly))

        val dnsAndIp = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.DnsNotFound),
            AddressProbeResult("${https}192.168.1.42:8443", AddressProbeState.TimedOut),
        )
        assertEquals(ConnectionReason.DNS_NOT_FOUND_WITH_IP, ConnectionModel.classify(dnsAndIp))
    }

    @Test
    fun classifyNoAnswerWhenTimedOutOrRefused() {
        val r = listOf(
            AddressProbeResult("${https}192.168.1.42", AddressProbeState.Refused),
            AddressProbeResult("${https}10.0.0.5", AddressProbeState.TimedOut),
        )
        assertEquals(ConnectionReason.NO_ANSWER, ConnectionModel.classify(r))
    }

    @Test
    fun classifyCertMismatchOnlyWhenNoUnreachableAddressesAndKeepsAutoRetry() {
        val allRefused = listOf(
            AddressProbeResult("${https}192.168.1.42", AddressProbeState.CertMismatch("CA mismatch")),
        )
        assertEquals(ConnectionReason.CERT_MISMATCH, ConnectionModel.classify(allRefused))
        val copy = ConnectionModel.copyFor(ConnectionReason.CERT_MISMATCH)
        assertTrue(copy.allowAutoRetry)
        assertTrue(copy.title.contains("paired with"))
        assertEquals(30, ConnectionModel.retryDelaySeconds(0, ConnectionReason.CERT_MISMATCH))
        assertEquals(30, ConnectionModel.retryDelaySeconds(3, ConnectionReason.CERT_MISMATCH))
    }

    @Test
    fun classifyOneRefusedAndOneTimedOutUsesNormalCantReachWithOtherNetworkNote() {
        val r = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.TimedOut),
            AddressProbeResult("${https}192.168.1.42", AddressProbeState.CertMismatch("CA mismatch")),
        )
        assertEquals(ConnectionReason.NO_ANSWER, ConnectionModel.classify(r))
        val note = ConnectionModel.otherNetworkCertNote(r, ConnectionReason.NO_ANSWER)
        assertEquals(
            "Another device answered at 192.168.1.42. That's normal on a different network.",
            note,
        )

        val dnsAndRefused = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.DnsNotFound),
            AddressProbeResult("${https}192.168.1.42", AddressProbeState.CertMismatch("CA mismatch")),
        )
        assertEquals(ConnectionReason.DNS_NOT_FOUND_WITH_IP, ConnectionModel.classify(dnsAndRefused))
    }

    @Test
    fun classifyPhoneRemovedBeatsOtherErrorsAndDisablesAutoRetry() {
        val r = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.TimedOut),
            AddressProbeResult("${https}192.168.1.42", AddressProbeState.Removed),
        )
        assertEquals(ConnectionReason.PHONE_REMOVED, ConnectionModel.classify(r))
        val copy = ConnectionModel.copyFor(ConnectionReason.PHONE_REMOVED)
        assertFalse(copy.allowAutoRetry)
        assertTrue(copy.message.contains("pair again", ignoreCase = true))
    }

    @Test
    fun retryBackoffScheduleIs2_5_15_30() {
        assertEquals(2, ConnectionModel.retryDelaySeconds(0))
        assertEquals(5, ConnectionModel.retryDelaySeconds(1))
        assertEquals(15, ConnectionModel.retryDelaySeconds(2))
        assertEquals(30, ConnectionModel.retryDelaySeconds(3))
        assertEquals(30, ConnectionModel.retryDelaySeconds(10))
    }

    @Test
    fun probeUpdateGuardDropsStaleGenerations() {
        val guard = ProbeUpdateGuard()
        val gen1 = guard.beginNext()
        assertTrue(guard.shouldAccept(gen1, isCancelled = false))
        assertFalse(guard.shouldAccept(gen1, isCancelled = true))

        val gen2 = guard.beginNext()
        assertFalse(guard.shouldAccept(gen1, isCancelled = false))
        assertTrue(guard.shouldAccept(gen2, isCancelled = false))
    }

    @Test
    fun classifyExceptionOnlyMapsExplicitHubCertRefusalToCertMismatch() {
        val refused = SSLHandshakeException("handshake failed").apply {
            initCause(HubCertificateRefusedException("CA aabb isn't the paired one"))
        }
        val stateRefused = HubProbe.classifyException(refused)
        assertTrue(stateRefused is AddressProbeState.CertMismatch)
        assertEquals("CA aabb isn't the paired one", (stateRefused as AddressProbeState.CertMismatch).detail)

        // Generic SSLException (e.g. connection cut mid-handshake) must NOT be CertMismatch.
        val genericSsl = SSLHandshakeException("Connection reset by peer")
        val stateGeneric = HubProbe.classifyException(genericSsl)
        assertFalse(stateGeneric is AddressProbeState.CertMismatch)
        assertTrue(stateGeneric is AddressProbeState.Other)
    }

    @Test
    fun formatDetailsIncludesEveryAddressAndCertDetail() {
        val text = ConnectionModel.formatDetails(
            results = listOf(
                AddressProbeResult("${https}hub.local", AddressProbeState.DnsNotFound, "UnknownHostException"),
                AddressProbeResult("${https}192.168.1.42:8443", AddressProbeState.TimedOut, "SocketTimeoutException"),
            ),
            certDetail = "CA aabbcc isn't the paired one",
        )
        assertTrue(text.contains("hub.local: UnknownHostException"))
        assertTrue(text.contains("192.168.1.42:8443: SocketTimeoutException"))
        assertTrue(text.contains("Certificate check: CA aabbcc isn't the paired one"))
    }

    // ---- Per-server storage & crash-safe migration ----

    private class MemoryKv : KeyValueStore {
        val map = LinkedHashMap<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) { map[key] = value }
        override fun remove(key: String) { map.remove(key) }
    }

    private class MemoryTokens(
        var failSave: Boolean = false,
        var failReadLegacy: Boolean = false,
    ) : TokenBackend {
        val byId = LinkedHashMap<String, String>()
        var legacy: String? = null

        override fun readResult(serverId: String): TokenReadResult {
            val v = byId[serverId]
            return if (v != null) TokenReadResult.Found(v) else TokenReadResult.NotFound
        }

        override fun save(serverId: String, token: String): Boolean {
            if (failSave) return false
            byId[serverId] = token
            return true
        }

        override fun clear(serverId: String) { byId.remove(serverId) }

        override fun readLegacyResult(): TokenReadResult {
            if (failReadLegacy) return TokenReadResult.Error
            val v = legacy
            return if (v != null) TokenReadResult.Found(v) else TokenReadResult.NotFound
        }

        override fun clearLegacy() { legacy = null }
    }

    @Test
    fun migrateLegacySingleServerCleanlyWithoutReparing() {
        val store = MemoryKv()
        val legacyAddr = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_ORIGIN, "${https}hub.local")
            putString(
                ServerStoreEngine.LEGACY_KEY_LIST,
                JSONArray(listOf("${https}hub.local", "${https}192.168.1.10:8443")).toString(),
            )
        }
        val legacyTrust = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_CA_PIN, "deadbeef1234")
        }
        val tokens = MemoryTokens().apply {
            legacy = "secret-pairing-token"
        }

        val engine = ServerStoreEngine(store, legacyAddr, legacyTrust, tokens) { "srv-1" }
        engine.migrateIfNeeded()

        val active = engine.activeServer()
        assertNotNull(active)
        assertEquals("srv-1", active!!.id)
        assertEquals(listOf("${https}hub.local", "${https}192.168.1.10:8443"), active.addresses)
        assertEquals("deadbeef1234", active.pinnedCA)
        assertEquals(TokenReadResult.Found("secret-pairing-token"), tokens.readResult("srv-1"))

        // Legacy keys removed after migration
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_LIST))
        assertNull(legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertEquals(TokenReadResult.NotFound, tokens.readLegacyResult())
    }

    @Test
    fun migrateKeepsAllLegacyKeysWhenTokenSaveFailsAndRetriesLater() {
        val store = MemoryKv()
        val legacyAddr = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_ORIGIN, "${https}hub.local")
        }
        val legacyTrust = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_CA_PIN, "deadbeef1234")
        }
        val tokens = MemoryTokens(failSave = true).apply {
            legacy = "secret-pairing-token"
        }

        val engine = ServerStoreEngine(store, legacyAddr, legacyTrust, tokens) { "srv-1" }
        engine.migrateIfNeeded()

        // All legacy keys must remain intact and active token fallback still works.
        assertEquals("${https}hub.local", legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertEquals("deadbeef1234", legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertEquals(TokenReadResult.Found("secret-pairing-token"), tokens.readLegacyResult())
        assertEquals("secret-pairing-token", engine.readActiveToken())

        // On next start, once save succeeds, migration completes and cleans up legacy keys.
        tokens.failSave = false
        engine.migrateIfNeeded()
        assertEquals("srv-1", engine.activeServerId)
        assertEquals("secret-pairing-token", engine.readActiveToken())
        assertEquals(TokenReadResult.Found("secret-pairing-token"), tokens.readResult("srv-1"))
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertNull(legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertEquals(TokenReadResult.NotFound, tokens.readLegacyResult())
    }

    @Test
    fun migrateKeepsAllLegacyKeysWhenLegacyTokenReadFails() {
        val store = MemoryKv()
        val legacyAddr = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_ORIGIN, "${https}hub.local")
        }
        val legacyTrust = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_CA_PIN, "deadbeef1234")
        }
        val tokens = MemoryTokens(failReadLegacy = true).apply {
            legacy = "secret-pairing-token"
        }

        val engine = ServerStoreEngine(store, legacyAddr, legacyTrust, tokens) { "srv-1" }
        engine.migrateIfNeeded()

        // Migration aborted without deleting any legacy keys.
        assertEquals("${https}hub.local", legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertEquals("deadbeef1234", legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertEquals("secret-pairing-token", tokens.legacy)

        // Once keystore is readable again, next start completes migration cleanly.
        tokens.failReadLegacy = false
        engine.migrateIfNeeded()
        assertEquals("srv-1", engine.activeServerId)
        assertEquals("secret-pairing-token", engine.readActiveToken())
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertNull(legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertEquals(TokenReadResult.NotFound, tokens.readLegacyResult())
    }

    @Test
    fun migrateRecoversWhenInterruptedAfterCopyingTokenBeforeSavingServer() {
        val store = MemoryKv().apply {
            putString(ServerStoreEngine.KEY_MIGRATING_ID, "srv-interrupted")
        }
        val legacyAddr = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_ORIGIN, "${https}hub.local")
        }
        val legacyTrust = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_CA_PIN, "cafebabe")
        }
        val tokens = MemoryTokens().apply {
            legacy = "tok-1"
            byId["srv-interrupted"] = "tok-1" // already copied before simulated crash
        }

        val engine = ServerStoreEngine(store, legacyAddr, legacyTrust, tokens) { "srv-unused" }
        engine.migrateIfNeeded()

        // Reused the in-flight ID rather than creating an orphan
        assertEquals(1, engine.servers().size)
        assertEquals("srv-interrupted", engine.activeServerId)
        assertEquals(TokenReadResult.Found("tok-1"), tokens.readResult("srv-interrupted"))
        assertEquals("cafebabe", engine.activeServer()?.pinnedCA)
        assertEquals(listOf("${https}hub.local"), engine.activeServer()?.addresses)
        assertEquals(TokenReadResult.NotFound, tokens.readLegacyResult())
        assertNull(store.getString(ServerStoreEngine.KEY_MIGRATING_ID))
    }

    @Test
    fun migrateRecoversWhenInterruptedAfterSavingServerBeforeDeletingLegacyKeys() {
        val store = MemoryKv()
        val legacyAddr = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_ORIGIN, "${https}hub.local")
        }
        val legacyTrust = MemoryKv().apply {
            putString(ServerStoreEngine.LEGACY_KEY_CA_PIN, "feedface")
        }
        val tokens = MemoryTokens().apply {
            legacy = "tok-2"
        }

        // Simulate crash after server record was saved, even without token/CA patched yet
        val partialRecord = ServerRecord(id = "srv-partial", addresses = listOf("${https}hub.local"))
        store.putString(ServerStoreEngine.KEY_SERVERS, JSONArray(listOf(partialRecord.toJson())).toString())

        val engine = ServerStoreEngine(store, legacyAddr, legacyTrust, tokens) { "srv-new" }
        engine.migrateIfNeeded()

        assertEquals(1, engine.servers().size)
        assertEquals("srv-partial", engine.activeServerId)
        assertEquals(TokenReadResult.Found("tok-2"), tokens.readResult("srv-partial"))
        assertEquals("feedface", engine.activeServer()?.pinnedCA)
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertNull(legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertEquals(TokenReadResult.NotFound, tokens.readLegacyResult())
    }

    /** The old version's data, with a keystore that can't be read yet. */
    private fun unreadableLegacy(tokens: MemoryTokens, legacyAddr: MemoryKv = MemoryKv()): ServerStoreEngine {
        legacyAddr.putString(ServerStoreEngine.LEGACY_KEY_ORIGIN, "${https}hub.local")
        val legacyTrust = MemoryKv().apply { putString(ServerStoreEngine.LEGACY_KEY_CA_PIN, "oldca") }
        tokens.legacy = "old-token"
        var n = 0
        return ServerStoreEngine(MemoryKv(), legacyAddr, legacyTrust, tokens) { "srv-${++n}" }.also { it.migrateIfNeeded() }
    }

    @Test
    fun unreadableTokenStillKnowsTheHub() {
        val active = unreadableLegacy(MemoryTokens(failReadLegacy = true)).activeServer()
        assertEquals(listOf("${https}hub.local"), active?.addresses)
        assertEquals("oldca", active?.pinnedCA)
    }

    @Test
    fun unfinishedMigrationNeverOverwritesANewerToken() {
        val tokens = MemoryTokens(failReadLegacy = true)
        val engine = unreadableLegacy(tokens)
        tokens.save("srv-1", "newer-token")
        tokens.failReadLegacy = false
        engine.migrateIfNeeded()
        assertEquals("newer-token", engine.readActiveToken())
        assertEquals(TokenReadResult.NotFound, tokens.readLegacyResult())
    }

    @Test
    fun resetDuringUnfinishedMigrationDoesNotBringTheOldHubBack() {
        val tokens = MemoryTokens(failReadLegacy = true)
        val legacyAddr = MemoryKv()
        val engine = unreadableLegacy(tokens, legacyAddr)
        engine.removeServer("srv-1")
        tokens.failReadLegacy = false
        engine.migrateIfNeeded()
        assertNull(engine.activeServer())
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        engine.beginNewServer("${https}other.local")
        engine.migrateIfNeeded()
        assertNull(engine.activeServer()?.pinnedCA)
        assertNull(engine.readActiveToken())
    }

    @Test
    fun onlyTheFirstCaIsPinned() {
        val engine = ServerStoreEngine(MemoryKv(), MemoryKv(), MemoryKv(), MemoryTokens()) { "srv-1" }
        assertEquals(false, engine.pinIfAbsent("aa"))
        engine.beginNewServer("${https}hub.local")
        assertEquals(true, engine.pinIfAbsent("aa"))
        assertEquals(true, engine.pinIfAbsent("aa"))
        assertEquals(false, engine.pinIfAbsent("bb"))
        assertEquals("aa", engine.activeServer()?.pinnedCA)
    }

    @Test
    fun concurrentUpdatesToPinAndAddressesDoNotLoseEitherWrite() {
        val store = MemoryKv()
        val tokens = MemoryTokens()
        val engine = ServerStoreEngine(store, MemoryKv(), MemoryKv(), tokens) { "srv-race" }
        engine.beginNewServer("${https}hub.local")

        val pool = Executors.newFixedThreadPool(8)
        try {
            val tasks = mutableListOf<Callable<Unit>>()
            // 4 threads setting/refreshing pinnedCA, 4 threads adding distinct addresses
            for (t in 0 until 4) {
                tasks.add(Callable {
                    repeat(50) {
                        engine.updateActive { it.copy(pinnedCA = "pinned-ca-fp") }
                    }
                })
                tasks.add(Callable {
                    repeat(50) { i ->
                        val addr = "${https}10.0.$t.$i:8443"
                        engine.updateActive { rec ->
                            if (addr in rec.addresses) rec else rec.copy(addresses = rec.addresses + addr)
                        }
                    }
                })
            }
            pool.invokeAll(tasks).forEach { it.get() }
        } finally {
            pool.shutdownNow()
        }

        val active = engine.activeServer()
        assertNotNull(active)
        assertEquals("pinned-ca-fp", active!!.pinnedCA)
        // 1 initial address + 4 * 50 distinct addresses = 201
        assertEquals(201, active.addresses.size)
    }

    @Test
    fun multiServerRecordsStayIsolatedOnRemoval() {
        val store = MemoryKv()
        val tokens = MemoryTokens()
        val seq = ArrayDeque(listOf("srv-home", "srv-work"))
        val engine = ServerStoreEngine(store, MemoryKv(), MemoryKv(), tokens) { seq.removeFirst() }

        val home = engine.beginNewServer("${https}home.local")
        tokens.save(home.id, "tok-home")
        engine.updateActive { it.copy(name = "Home", pinnedCA = "ca-home") }

        val work = engine.beginNewServer("${https}work.local")
        tokens.save(work.id, "tok-work")
        engine.updateActive { it.copy(name = "Work", pinnedCA = "ca-work") }

        assertEquals(2, engine.servers().size)
        assertEquals("srv-work", engine.activeServerId)

        engine.removeServer("srv-work")
        assertEquals(1, engine.servers().size)
        assertEquals(TokenReadResult.NotFound, tokens.readResult("srv-work"))
        assertEquals(TokenReadResult.Found("tok-home"), tokens.readResult("srv-home"))
        assertEquals("srv-home", engine.activeServerId)
    }

    // ---- Part B: Address classification, validation, and primary head start ----

    @Test
    fun classifyAddressKindIdentifiesNameHomeNetworkAndTailscale() {
        assertEquals(AddressKind.NAME, ConnectionModel.classifyAddressKind("${https}spoolbook.local"))
        assertEquals(AddressKind.NAME, ConnectionModel.classifyAddressKind("${https}hub.example.org:8443"))
        assertEquals(AddressKind.HOME_NETWORK, ConnectionModel.classifyAddressKind("${https}192.168.1.42:8443"))
        assertEquals(AddressKind.HOME_NETWORK, ConnectionModel.classifyAddressKind("${https}10.0.0.5:8443"))
        assertEquals(AddressKind.TAILSCALE, ConnectionModel.classifyAddressKind("${https}my-mac.tail1234.ts.net:8443"))
        assertEquals(AddressKind.TAILSCALE, ConnectionModel.classifyAddressKind("${https}100.64.0.1:8443"))
        assertEquals(AddressKind.TAILSCALE, ConnectionModel.classifyAddressKind("${https}100.127.255.254:8443"))
        assertEquals(AddressKind.TAILSCALE, ConnectionModel.classifyAddressKind("${https}[fd7a:115c:a1e0::1]:8443"))
        assertEquals(AddressKind.HOME_NETWORK, ConnectionModel.classifyAddressKind("${https}100.63.255.254:8443"))
        assertEquals(AddressKind.HOME_NETWORK, ConnectionModel.classifyAddressKind("${https}100.128.0.1:8443"))
    }

    @Test
    fun validateUserAddressAcceptsValidAndRejectsUnsafeInputs() {
        val http = "http" + "://"
        assertEquals("${https}hub.local:8443", ConnectionModel.validateUserAddress("hub.local:8443").getOrNull())
        assertEquals("${https}192.168.1.42:8443", ConnectionModel.validateUserAddress("${https}192.168.1.42:8443/").getOrNull())
        assertEquals("${https}hub.local", ConnectionModel.validateUserAddress("${https}HUB.LOCAL:443").getOrNull())
        assertEquals(
            "${https}[fd7a:115c:a1e0::1]:8443",
            ConnectionModel.validateUserAddress("${https}[fd7a:115c:a1e0::1]:8443").getOrNull(),
        )

        val rejected = listOf(
            "",
            "${http}hub.local:8443",
            "ftp" + "://hub.local",
            "${https}user@hub.local:8443",
            "${https}hub.local:8443/pair",
            "${https}hub.local:8443?a=1",
            "${https}hub.local:8443#frag",
            "${https}*.local:8443",
            "localhost:8443",
            "foo.localhost:8443",
            "127.0.0.1:8443",
            "127.0.1.1:8443",
            "[::1]:8443",
            "0.0.0.0:8443",
            "[::]:8443",
            "hub .local:8443",
        )
        for (bad in rejected) {
            val res = ConnectionModel.validateUserAddress(bad)
            assertTrue("Expected '$bad' to be rejected", res.isFailure)
        }
    }

    @Test
    fun probeAllWithRunnerGivesPrimaryHeadStartAndLaunchesRestOnFastFailure() {
        val primary = "${https}primary.local:8443"
        val secondary = "${https}192.168.1.20:8443"

        // 1) Primary answers quickly within head start -> wins without starting secondary.
        val started1 = java.util.Collections.synchronizedList(mutableListOf<String>())
        val summary1 = kotlinx.coroutines.runBlocking {
            HubProbe.probeAllWithRunner(
                bases = listOf(primary, secondary),
                primaryHeadStartMs = 300L,
                callbackDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
                onUpdate = {},
                probe = { base ->
                    started1.add(base)
                    kotlinx.coroutines.delay(20L)
                    AddressProbeResult(base, AddressProbeState.Answered(name = "Hub", urls = emptyList(), paired = true))
                },
            )
        }
        assertEquals(primary, summary1.winner)
        assertEquals(listOf(primary), started1)

        // 2) Primary fails fast -> secondary launches immediately without waiting full head start.
        val startNs2 = System.nanoTime()
        val summary2 = kotlinx.coroutines.runBlocking {
            HubProbe.probeAllWithRunner(
                bases = listOf(primary, secondary),
                primaryHeadStartMs = 2_000L,
                callbackDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
                onUpdate = {},
                probe = { base ->
                    if (base == primary) {
                        AddressProbeResult(base, AddressProbeState.DnsNotFound)
                    } else {
                        kotlinx.coroutines.delay(20L)
                        AddressProbeResult(base, AddressProbeState.Answered(name = "Hub", urls = emptyList(), paired = true))
                    }
                },
            )
        }
        val elapsedMs2 = (System.nanoTime() - startNs2) / 1_000_000L
        assertEquals(secondary, summary2.winner)
        assertTrue("Expected fast failover (< 500ms), took ${elapsedMs2}ms", elapsedMs2 < 500L)

        // 3) Primary hangs -> secondary starts after head start and wins.
        val startNs3 = System.nanoTime()
        val summary3 = kotlinx.coroutines.runBlocking {
            HubProbe.probeAllWithRunner(
                bases = listOf(primary, secondary),
                primaryHeadStartMs = 120L,
                callbackDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
                onUpdate = {},
                probe = { base ->
                    if (base == primary) {
                        kotlinx.coroutines.delay(5_000L)
                        AddressProbeResult(base, AddressProbeState.TimedOut)
                    } else {
                        kotlinx.coroutines.delay(20L)
                        AddressProbeResult(base, AddressProbeState.Answered(name = "Hub", urls = emptyList(), paired = true))
                    }
                },
            )
        }
        val elapsedMs3 = (System.nanoTime() - startNs3) / 1_000_000L
        assertEquals(secondary, summary3.winner)
        assertTrue("Expected head start before secondary (>= 100ms), took ${elapsedMs3}ms", elapsedMs3 >= 100L)
        assertTrue("Expected secondary to cancel hanging primary (< 800ms), took ${elapsedMs3}ms", elapsedMs3 < 800L)
    }

    @Test
    fun unfinishedMigrationDoesNotLeakLegacyTokenToNewServer() {
        val tokens = MemoryTokens(failReadLegacy = true)
        val engine = unreadableLegacy(tokens)
        tokens.failReadLegacy = false
        assertEquals("old-token", engine.readToken("srv-1"))
        assertEquals("old-token", engine.readActiveToken())

        val b = engine.beginNewServer("${https}new-hub.local:8443")
        assertEquals(b.id, engine.activeServerId)

        assertNull(engine.readToken(b.id))
        assertNull(engine.readActiveToken())
        assertEquals("old-token", engine.readToken("srv-1"))
        assertEquals(TokenReadResult.Found("old-token"), tokens.readLegacyResult())
    }

    @Test
    fun mergeDuplicateByCAKeepsOldNameOrderMovesTokenAndAppendsNewAddresses() {
        val ids = ArrayDeque(listOf("srv-old", "srv-new"))
        val engine = ServerStoreEngine(MemoryKv(), MemoryKv(), MemoryKv(), MemoryTokens()) { ids.removeFirst() }

        val old = engine.beginNewServer("${https}old-1.local:8443", listOf("192.168.1.10:8443"))
        engine.renameServer(old.id, "Home Workshop")
        engine.saveToken(old.id, "tok-old")
        engine.updateServer(old.id) { it.copy(pinnedCA = "abcdef0123456789") }

        val newer = engine.beginNewServer("${https}100.64.0.9:8443", listOf("192.168.1.10:8443"))
        engine.saveToken(newer.id, "tok-new")
        engine.updateServer(newer.id) { it.copy(pinnedCA = "abcdef0123456789") }

        val keptId = engine.mergeDuplicateByCA(newer.id, "ABCDEF0123456789")
        assertEquals(old.id, keptId)
        assertEquals(old.id, engine.activeServerId)
        assertEquals(1, engine.servers().size)

        val merged = engine.server(old.id)
        assertEquals("Home Workshop", merged?.name)
        assertEquals(
            listOf(
                "${https}old-1.local:8443",
                "${https}192.168.1.10:8443",
                "${https}100.64.0.9:8443",
            ),
            merged?.addresses,
        )
        assertEquals("tok-new", engine.readToken(old.id))
        assertNull(engine.readToken(newer.id))
    }
}
