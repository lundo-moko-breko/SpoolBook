package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HubStoreTest {
    private val scheme = "https" + "://"

    @Test
    fun normalizeAndMergeAddressesDeduplicatesAndDropsLocalhost() {
        val merged = HubAddresses.mergeAddresses(
            existing = listOf("${scheme}192.168.1.10:8443", "${scheme}hub.local"),
            items = listOf("hub.local", "localhost:8443", "10.0.0.5:8443", "${scheme}hub.lan"),
            first = true,
        )
        assertEquals(
            listOf(
                "${scheme}hub.local",
                "${scheme}10.0.0.5:8443",
                "${scheme}hub.lan",
                "${scheme}192.168.1.10:8443",
            ),
            merged,
        )
    }

    @Test
    fun nextAddressSkipsFailingAndTriedHostsAndPreservesPathAndFragment() {
        val candidates = listOf(
            "${scheme}hub.local:8443",
            "${scheme}192.168.1.20:8443",
            "${scheme}100.64.0.5:8443",
        )
        val next1 = HubAddresses.nextAddress(
            candidates = candidates,
            failingUrl = "${scheme}hub.local:8443/pair#abc123&alt=192.168.1.20:8443",
            tried = setOf("${scheme}hub.local:8443"),
        )
        assertEquals("${scheme}192.168.1.20:8443/pair#abc123&alt=192.168.1.20:8443", next1)

        val next2 = HubAddresses.nextAddress(
            candidates = candidates,
            failingUrl = "${scheme}192.168.1.20:8443/vault?tab=1",
            tried = setOf("${scheme}hub.local:8443", "${scheme}192.168.1.20:8443"),
        )
        assertEquals("${scheme}100.64.0.5:8443/vault?tab=1", next2)

        val none = HubAddresses.nextAddress(
            candidates = candidates,
            failingUrl = "${scheme}100.64.0.5:8443/",
            tried = candidates.toSet(),
        )
        assertNull(none)
    }

    @Test
    fun parsePairUrlValidatesHttpsAndExtractsAltHosts() {
        val sample = "${scheme}hub.local:8443/pair#tok123&alt=192.168.1.10:8443,100.64.0.1:8443"
        val parsed = HubAddresses.parsePairUrl(sample)
        assertEquals(sample, parsed?.first)
        assertEquals(listOf("192.168.1.10:8443", "100.64.0.1:8443"), parsed?.second)

        assertNull(HubAddresses.parsePairUrl("http" + "://hub.local/pair#tok123"))
        assertNull(HubAddresses.parsePairUrl("${scheme}hub.local/other#tok123"))
        assertNull(HubAddresses.parsePairUrl("${scheme}hub.local/pair"))
    }

    @Test
    fun bridgeScriptIncludesPlatformAndroidAndToken() {
        val script = Bridge.script("secret-tok")
        assertTrue(script.contains("""platform: "android""""))
        assertTrue(script.contains("""token: "secret-tok""""))
        assertTrue(script.contains("openSite"))
        assertTrue(script.contains("writeTag"))

        val noToken = Bridge.script(null)
        assertTrue(noToken.contains("token: null"))
    }
}
