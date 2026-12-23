package app.spoolbook.phone

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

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
    fun classifyCertMismatchBeatsOtherErrorsAndDisablesAutoRetry() {
        val r = listOf(
            AddressProbeResult("${https}hub.local", AddressProbeState.DnsNotFound),
            AddressProbeResult("${https}192.168.1.42", AddressProbeState.CertMismatch("CA mismatch")),
        )
        assertEquals(ConnectionReason.CERT_MISMATCH, ConnectionModel.classify(r))
        val copy = ConnectionModel.copyFor(ConnectionReason.CERT_MISMATCH)
        assertFalse(copy.allowAutoRetry)
        assertTrue(copy.title.contains("paired with"))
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

    private class MemoryTokens : TokenBackend {
        val byId = LinkedHashMap<String, String>()
        var legacy: String? = null
        override fun read(serverId: String): String? = byId[serverId]
        override fun save(serverId: String, token: String) { byId[serverId] = token }
        override fun clear(serverId: String) { byId.remove(serverId) }
        override fun readLegacy(): String? = legacy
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
        assertEquals("secret-pairing-token", tokens.read("srv-1"))

        // Legacy keys removed after migration
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_LIST))
        assertNull(legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertNull(tokens.readLegacy())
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
        assertEquals("tok-1", tokens.read("srv-interrupted"))
        assertEquals("cafebabe", engine.activeServer()?.pinnedCA)
        assertEquals(listOf("${https}hub.local"), engine.activeServer()?.addresses)
        assertNull(tokens.readLegacy())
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
        assertEquals("tok-2", tokens.read("srv-partial"))
        assertEquals("feedface", engine.activeServer()?.pinnedCA)
        assertNull(legacyAddr.getString(ServerStoreEngine.LEGACY_KEY_ORIGIN))
        assertNull(legacyTrust.getString(ServerStoreEngine.LEGACY_KEY_CA_PIN))
        assertNull(tokens.readLegacy())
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
        assertNull(tokens.read("srv-work"))
        assertEquals("tok-home", tokens.read("srv-home"))
        assertEquals("srv-home", engine.activeServerId)
    }
}
