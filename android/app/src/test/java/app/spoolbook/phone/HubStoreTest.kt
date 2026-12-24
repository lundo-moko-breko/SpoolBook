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
}
