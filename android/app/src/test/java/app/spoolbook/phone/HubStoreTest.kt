package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HubStoreTest {
    private val https = "https" + "://"
    private val http = "http" + "://"

    @Test
    fun normalizeAndMergeAddressesDeduplicatesAndDropsLocalhost() {
        val merged = HubAddresses.mergeAddresses(
            existing = listOf("${https}192.168.1.10:8443", "${https}hub.local"),
            items = listOf("hub.local", "localhost:8443", "10.0.0.5:8443", "${https}hub.lan"),
            first = true,
        )
        assertEquals(
            listOf(
                "${https}hub.local",
                "${https}10.0.0.5:8443",
                "${https}hub.lan",
                "${https}192.168.1.10:8443",
            ),
            merged,
        )
    }

    @Test
    fun nextAddressSkipsFailingAndTriedHostsAndPreservesPathAndFragment() {
        val candidates = listOf(
            "${https}hub.local:8443",
            "${https}192.168.1.20:8443",
            "${https}100.64.0.5:8443",
        )
        val next1 = HubAddresses.nextAddress(
            candidates = candidates,
            failingUrl = "${https}hub.local:8443/pair#abc123&alt=192.168.1.20:8443",
            tried = setOf("${https}hub.local:8443"),
        )
        assertEquals("${https}192.168.1.20:8443/pair#abc123&alt=192.168.1.20:8443", next1)

        val next2 = HubAddresses.nextAddress(
            candidates = candidates,
            failingUrl = "${https}192.168.1.20:8443/vault?tab=1",
            tried = setOf("${https}hub.local:8443", "${https}192.168.1.20:8443"),
        )
        assertEquals("${https}100.64.0.5:8443/vault?tab=1", next2)

        val none = HubAddresses.nextAddress(
            candidates = candidates,
            failingUrl = "${https}100.64.0.5:8443/",
            tried = candidates.toSet(),
        )
        assertNull(none)
    }

    @Test
    fun parsePairUrlValidatesHttpsAndExtractsAltHostsAndCaPrefix() {
        val caHex = "0123456789abcdef0123456789abcdef"
        val sample = "${https}hub.local:8443/pair#tok123&alt=192.168.1.10:8443,100.64.0.1:8443&ca=$caHex"
        val parsed = HubAddresses.parsePairUrl(sample)
        assertEquals(sample, parsed?.url)
        assertEquals(listOf("192.168.1.10:8443", "100.64.0.1:8443"), parsed?.alt)
        assertEquals(caHex, parsed?.caPrefix)

        val legacy = "${https}hub.local:8443/pair#tok123&alt=192.168.1.10:8443"
        val parsedLegacy = HubAddresses.parsePairUrl(legacy)
        assertEquals(legacy, parsedLegacy?.url)
        assertNull(parsedLegacy?.caPrefix)

        assertNull(HubAddresses.parsePairUrl("${https}hub.local:8443/pair#tok123&ca=not-hex"))
        assertNull(HubAddresses.parsePairUrl("${https}user@hub.local/pair#tok123"))
        assertNull(HubAddresses.parsePairUrl("${https}localhost:8443/pair#tok123"))
        assertNull(HubAddresses.parsePairUrl("${https}127.0.0.1:8443/pair#tok123"))
        assertNull(HubAddresses.parsePairUrl("${http}hub.local/pair#tok123"))
        assertNull(HubAddresses.parsePairUrl("${https}hub.local/other#tok123"))
        assertNull(HubAddresses.parsePairUrl("${https}hub.local/pair"))
    }

    @Test
    fun learnedAddressesAppendWithoutReorderingAndSkipRemoved() {
        val base = listOf("${https}192.168.1.20:8443", "${https}hub.local:8443")
        val removed = listOf("${https}10.0.0.9:8443")
        val merged = HubAddresses.mergeLearnedAddresses(
            existing = base,
            removed = removed,
            learned = listOf("hub.local:8443", "10.0.0.9:8443", "100.64.0.5:8443"),
        )
        assertEquals(
            listOf("${https}192.168.1.20:8443", "${https}hub.local:8443", "${https}100.64.0.5:8443"),
            merged,
        )

        val (afterManual, removedAfterManual) = HubAddresses.addManualAddress(
            existing = merged,
            removed = removed,
            origin = "${https}10.0.0.9:8443",
        )
        assertTrue("${https}10.0.0.9:8443" in afterManual)
        assertFalse("${https}10.0.0.9:8443" in removedAfterManual)

        val (afterRemove, removedAfter) = HubAddresses.removeAddress(
            existing = listOf("${https}a.local", "${https}b.local"),
            removed = emptyList(),
            origin = "${https}a.local",
        )
        assertEquals(listOf("${https}b.local"), afterRemove)
        assertEquals(listOf("${https}a.local"), removedAfter)

        val (stillOne, _) = HubAddresses.removeAddress(afterRemove, removedAfter, "${https}b.local")
        assertEquals(listOf("${https}b.local"), stillOne)

        assertEquals(
            listOf("${https}b.local", "${https}a.local"),
            HubAddresses.reorderAddresses(listOf("${https}a.local", "${https}b.local"), 0, 1),
        )
    }

    @Test
    fun learnedAddressesLeaveRoomForTypedOnes() {
        val learned = HubAddresses.mergeLearnedAddresses(emptyList(), emptyList(), (1..20).map { "h$it.local" })
        assertEquals(HubAddresses.MAX_LEARNED, learned.size)
        val (typed, _) = HubAddresses.addManualAddress(learned, emptyList(), "${https}mine.ts.net")
        assertEquals("${https}mine.ts.net", typed.last())
        // A longer list the person made is never cut by learning.
        val full = (1..12).map { "${https}m$it.local" }
        assertEquals(full, HubAddresses.mergeLearnedAddresses(full, emptyList(), listOf("new.local")))
    }

    @Test
    fun pageLoadsOnlyWhenThePinnedHubReplied() {
        assertTrue(HubProbe.reachedPinnedHub(AddressProbeState.HttpError(502)))
        assertFalse(HubProbe.reachedPinnedHub(AddressProbeState.CertMismatch("x")))
        assertFalse(HubProbe.reachedPinnedHub(AddressProbeState.TimedOut))
        assertFalse(HubProbe.reachedPinnedHub(AddressProbeState.Offline))
        assertFalse(HubProbe.reachedPinnedHub(AddressProbeState.Other("x")))
    }

    @Test
    fun bridgeScriptIncludesPlatformAndroidTokenAndMainFrameGuard() {
        val script = Bridge.script("secret-tok")
        assertTrue(script.contains("""platform: "android""""))
        assertTrue(script.contains("""token: "secret-tok""""))
        assertTrue(script.contains("window !== window.top"))
        assertTrue(script.contains("openSite"))
        assertTrue(script.contains("openAddresses"))
        assertTrue(script.contains("writeTag"))

        val noToken = Bridge.script(null)
        assertTrue(noToken.contains("token: null"))
    }

    @Test
    fun bridgeOriginCheckAllowsOnlyMainFramePairedHttpsOrigins() {
        val allowed = HubAddresses.collectAllowedOrigins(
            saved = listOf("${https}hub.local:8443", "${https}192.168.1.10"),
            primaryOrigin = "${https}hub.local:8443",
            extraUrl = "${https}100.64.0.5:443/pair#abc",
        )
        assertEquals(
            setOf("${https}hub.local:8443", "${https}192.168.1.10", "${https}100.64.0.5"),
            allowed,
        )

        // Main frame from paired origins (including default :443 normalization) -> allowed
        assertTrue(Bridge.isAllowedBridgeMessage("${https}hub.local:8443", true, allowed))
        assertTrue(Bridge.isAllowedBridgeMessage("${https}192.168.1.10:443", true, allowed))
        assertTrue(Bridge.isAllowedBridgeMessage("${https}100.64.0.5", true, allowed))

        // Iframes must be rejected even from a paired Hub origin
        assertFalse(Bridge.isAllowedBridgeMessage("${https}hub.local:8443", false, allowed))

        // Unpaired origins, wrong ports, HTTP downgrades, spoofing, and null origins -> rejected
        assertFalse(Bridge.isAllowedBridgeMessage("${https}evil.example", true, allowed))
        assertFalse(Bridge.isAllowedBridgeMessage("${https}hub.local:9443", true, allowed))
        assertFalse(Bridge.isAllowedBridgeMessage("${https}hub.local.evil.example:8443", true, allowed))
        assertFalse(Bridge.isAllowedBridgeMessage("${http}hub.local:8443", true, allowed))
        assertFalse(Bridge.isAllowedBridgeMessage("null", true, allowed))
        assertFalse(Bridge.isAllowedBridgeMessage(null, true, allowed))
        assertFalse(Bridge.isAllowedBridgeMessage("", true, allowed))
    }

    private class FakeKV : KeyValueStore {
        val map = mutableMapOf<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) { map[key] = value }
        override fun remove(key: String) { map.remove(key) }
    }

    private class FakeTokens : TokenBackend {
        val byId = mutableMapOf<String, String>()
        var legacy: String? = null
        override fun readResult(serverId: String): TokenReadResult =
            byId[serverId]?.let { TokenReadResult.Found(it) } ?: TokenReadResult.NotFound
        override fun save(serverId: String, token: String): Boolean {
            byId[serverId] = token
            return true
        }
        override fun clear(serverId: String) { byId.remove(serverId) }
        override fun readLegacyResult(): TokenReadResult =
            legacy?.let { TokenReadResult.Found(it) } ?: TokenReadResult.NotFound
        override fun clearLegacy() { legacy = null }
    }

    @Test
    fun switchRenameAndRemoveFallbackPreservePerServerIsolation() {
        val ids = ArrayDeque(listOf("srv-a", "srv-b", "srv-c"))
        val engine = ServerStoreEngine(
            store = FakeKV(),
            legacyAddrStore = FakeKV(),
            legacyTrustStore = FakeKV(),
            tokens = FakeTokens(),
            idGenerator = { ids.removeFirst() },
        )

        val a = engine.beginNewServer("${https}a.local:8443")
        engine.saveToken(a.id, "tok-a")
        engine.updateServer(a.id) { it.copy(name = "Home", pinnedCA = "ca-a") }

        val b = engine.beginNewServer("${https}b.local:8443")
        engine.saveToken(b.id, "tok-b")
        engine.updateServer(b.id) { it.copy(name = "Shop", pinnedCA = "ca-b") }

        val c = engine.beginNewServer("${https}c.local:8443")
        engine.saveToken(c.id, "tok-c")

        assertEquals("srv-c", engine.activeServerId)
        engine.switchServer("srv-a")
        assertEquals("srv-a", engine.activeServerId)

        engine.renameServer("srv-b", "  Garage  ")
        assertEquals("Garage", engine.server("srv-b")?.name)
        assertEquals("Home", engine.server("srv-a")?.name)

        // Removing active A falls back to B while keeping B's credentials intact.
        engine.removeServer("srv-a")
        assertEquals("srv-b", engine.activeServerId)
        assertNull(engine.readToken("srv-a"))
        assertEquals("tok-b", engine.readToken("srv-b"))
        assertEquals("ca-b", engine.server("srv-b")?.pinnedCA)

        // Removing non-active C keeps B active.
        engine.removeServer("srv-c")
        assertEquals("srv-b", engine.activeServerId)
        assertEquals(1, engine.servers().size)

        // Removing last server leaves no active server.
        engine.removeServer("srv-b")
        assertNull(engine.activeServerId)
        assertTrue(engine.servers().isEmpty())
    }

    @Test
    fun switchingMidProbeOrLoadNeverMixesTokensPinsOrOrigins() {
        val ids = ArrayDeque(listOf("srv-a", "srv-b"))
        val engine = ServerStoreEngine(
            store = FakeKV(),
            legacyAddrStore = FakeKV(),
            legacyTrustStore = FakeKV(),
            tokens = FakeTokens(),
            idGenerator = { ids.removeFirst() },
        )

        val a = engine.beginNewServer("${https}alpha.local:8443")
        engine.saveToken(a.id, "secret-alpha")
        engine.updateServer(a.id) { it.copy(pinnedCA = "ca-alpha") }

        val b = engine.beginNewServer("${https}beta.local:8443")
        engine.saveToken(b.id, "secret-beta")
        engine.updateServer(b.id) { it.copy(pinnedCA = "ca-beta") }

        engine.switchServer(a.id)
        val guard = ProbeUpdateGuard()
        val genA = guard.beginNext()
        val capturedToken = engine.readToken(a.id)
        val capturedPin = engine.server(a.id)?.pinnedCA
        val allowedA = HubAddresses.collectAllowedOrigins(a.addresses, a.addresses.first())

        // User switches to B while A's probe/load is in flight.
        guard.cancelActive()
        engine.switchServer(b.id)

        assertFalse(guard.shouldAccept(genA, isCancelled = false))
        assertEquals("secret-alpha", capturedToken)
        assertEquals("ca-alpha", capturedPin)
        assertFalse(Bridge.isAllowedBridgeMessage("${https}beta.local:8443", true, allowedA))

        // Late token save bound to A updates A only, never B.
        engine.saveToken(a.id, "rotated-alpha")
        assertEquals("rotated-alpha", engine.readToken(a.id))
        assertEquals("secret-beta", engine.readToken(b.id))

        // After A is removed, a late saveToken bound to A is rejected.
        engine.removeServer(a.id)
        assertFalse(engine.saveToken(a.id, "ghost-alpha"))
        assertEquals("secret-beta", engine.readToken(b.id))
    }

    @Test
    fun unfinishedMigrationDoesNotLeakLegacyTokenToNewServer() {
        val (_, tokens, engine) = unreadableLegacy()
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
        val engine = ServerStoreEngine(MemoryKV(), MemoryKV(), MemoryKV(), MemoryTokens()) { ids.removeFirst() }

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
