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
    fun parsePairUrlValidatesHttpsAndExtractsAltHosts() {
        val sample = "${https}hub.local:8443/pair#tok123&alt=192.168.1.10:8443,100.64.0.1:8443"
        val parsed = HubAddresses.parsePairUrl(sample)
        assertEquals(sample, parsed?.first)
        assertEquals(listOf("192.168.1.10:8443", "100.64.0.1:8443"), parsed?.second)

        assertNull(HubAddresses.parsePairUrl("${http}hub.local/pair#tok123"))
        assertNull(HubAddresses.parsePairUrl("${https}hub.local/other#tok123"))
        assertNull(HubAddresses.parsePairUrl("${https}hub.local/pair"))
    }

    @Test
    fun bridgeScriptIncludesPlatformAndroidTokenAndMainFrameGuard() {
        val script = Bridge.script("secret-tok")
        assertTrue(script.contains("""platform: "android""""))
        assertTrue(script.contains("""token: "secret-tok""""))
        assertTrue(script.contains("window !== window.top"))
        assertTrue(script.contains("openSite"))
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
