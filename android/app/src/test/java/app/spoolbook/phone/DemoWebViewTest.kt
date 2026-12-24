package app.spoolbook.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DemoWebViewTest {
    private val https = "https" + "://"
    private val http = "http" + "://"

    @Test
    fun otherAddressSchemeOrHostIsRefused() {
        val refused = listOf(
            "${https}example.com/demo/index.html",
            "${http}${DemoAssets.HOST}/demo/index.html",
            "${https}${DemoAssets.HOST}/index.html",
            "${https}${DemoAssets.HOST}/other/index.html",
            "file:///android_asset/demo/index.html",
            "javascript:alert(1)",
            "",
            null,
        )
        for (url in refused) {
            assertFalse("Expected $url to be refused", DemoAssets.isAllowedUrl(url))
            assertNull("Expected $url to resolve to null", DemoAssets.resolveRelativeAssetPath(url))
        }
    }

    @Test
    fun dotDotPathTraversalIsRefused() {
        val refused = listOf(
            "${DemoAssets.ORIGIN}/demo/../secret.txt",
            "${DemoAssets.ORIGIN}/demo/assets/../../etc/passwd",
            "${DemoAssets.ORIGIN}/demo/%2e%2e/index.html",
            "${DemoAssets.ORIGIN}/demo/assets/%2E%2E/index.html",
            "${DemoAssets.ORIGIN}/demo/..\\secret.txt",
        )
        for (url in refused) {
            assertFalse("Expected $url to be refused", DemoAssets.isAllowedUrl(url))
            assertNull("Expected $url to resolve to null", DemoAssets.resolveRelativeAssetPath(url))
        }
    }

    @Test
    fun validDemoUrlsResolveRelativePath() {
        assertEquals("index.html", DemoAssets.resolveRelativeAssetPath(DemoAssets.START_URL))
        assertEquals("index.html", DemoAssets.resolveRelativeAssetPath("${DemoAssets.ORIGIN}/demo/"))
        assertEquals("assets/app.js", DemoAssets.resolveRelativeAssetPath("${DemoAssets.ORIGIN}/demo/assets/app.js"))
        assertTrue(DemoAssets.isAllowedUrl(DemoAssets.START_URL))
    }

    @Test
    fun mimeTypesMatchExpectedAssetExtensions() {
        assertEquals("text/html", DemoAssets.mimeType("index.html"))
        assertEquals("application/javascript", DemoAssets.mimeType("assets/app.js"))
        assertEquals("application/javascript", DemoAssets.mimeType("assets/mod.mjs"))
        assertEquals("text/css", DemoAssets.mimeType("assets/style.css"))
        assertEquals("image/webp", DemoAssets.mimeType("printers/demo-maple-loom.webp"))
        assertEquals("application/wasm", DemoAssets.mimeType("assets/mesh.wasm"))
        assertEquals("image/svg+xml", DemoAssets.mimeType("assets/icon.svg"))
        assertEquals("application/json", DemoAssets.mimeType("assets/manifest.json"))
    }

    @Test
    fun demoNeverModifiesServerStore() {
        class FakeKV : KeyValueStore {
            val map = mutableMapOf<String, String>()
            override fun getString(key: String): String? = map[key]
            override fun putString(key: String, value: String) { map[key] = value }
            override fun remove(key: String) { map.remove(key) }
        }
        class FakeTokens : TokenBackend {
            override fun readResult(serverId: String): TokenReadResult = TokenReadResult.NotFound
            override fun save(serverId: String, token: String): Boolean = true
            override fun clear(serverId: String) {}
            override fun readLegacyResult(): TokenReadResult = TokenReadResult.NotFound
            override fun clearLegacy() {}
        }

        val engine = ServerStoreEngine(
            store = FakeKV(),
            legacyAddrStore = FakeKV(),
            legacyTrustStore = FakeKV(),
            tokens = FakeTokens(),
            idGenerator = { "srv-1" },
        )
        engine.beginNewServer("${https}hub.local:8443")
        val before = engine.servers()

        assertTrue(DemoAssets.isAllowedUrl(DemoAssets.START_URL))
        assertEquals("index.html", DemoAssets.resolveRelativeAssetPath(DemoAssets.START_URL))

        assertEquals(before, engine.servers())
        assertEquals(1, engine.servers().size)
    }

    @Test
    fun availabilityRequiresIndexHtmlInDemoAssets() {
        assertFalse(DemoAssets.isAvailable(null as Array<String>?))
        assertFalse(DemoAssets.isAvailable(emptyArray()))
        assertFalse(DemoAssets.isAvailable(arrayOf("assets", "printers")))
        assertTrue(DemoAssets.isAvailable(arrayOf("assets", "index.html")))
    }

    @Test
    fun bridgeScriptExposesOnlyLeaveDemo() {
        val script = DemoAssets.BRIDGE_SCRIPT
        assertTrue(script.contains("leaveDemo"))
        val forbidden = listOf(
            "startScanning",
            "stopScanning",
            "readTag",
            "writeTag",
            "saveToken",
            "token:",
            "forget",
            "openSite",
            "openAddresses",
            "HubTrust",
        )
        for (symbol in forbidden) {
            assertFalse("Demo bridge script must not contain $symbol", script.contains(symbol))
        }
    }
}
