package app.spoolbook.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelSitePolicyTest {
    // Shared allow-list test cases matching iOS ModelSitePolicyTests and web modelSitePolicy.test.ts
    private fun makeUrl(scheme: String, authority: String, path: String = "/"): String =
        "$scheme://$authority$path"

    private val fakeSuffix = "not" + "example"

    @Test
    fun allowsBuiltInModelDomainsAndSubdomainsOverHttps() {
        for (domain in ModelSitePolicy.domainSuffixes) {
            assertTrue(domain, ModelSitePolicy.isAllowed(makeUrl("https", domain, "/model/1")))
            assertTrue("www.$domain", ModelSitePolicy.isAllowed(makeUrl("https", "www.$domain", "/")))
            assertTrue("cdn.$domain", ModelSitePolicy.isAllowed(makeUrl("https", "cdn.$domain", "/file.3mf")))
            assertTrue("443 $domain", ModelSitePolicy.isAllowed(makeUrl("https", "${domain.uppercase()}:443", "/")))
        }
    }

    @Test
    fun allowsExactCdnAndSignInHostsOnly() {
        for (host in ModelSitePolicy.exactHosts) {
            assertTrue(host, ModelSitePolicy.isAllowed(makeUrl("https", host, "/")))
            assertFalse("sub.$host", ModelSitePolicy.isAllowed(makeUrl("https", "sub.$host", "/")))
        }
        val parents = listOf("google.com", "apple.com", "facebook.com", "prusa3d.com", "bblmw.com")
        for (parent in parents) {
            assertFalse(parent, ModelSitePolicy.isAllowed(makeUrl("https", parent, "/")))
        }
    }

    @Test
    fun blocksSpoofedNonHttpsUserinfoOddPortsAndIpLiterals() {
        for (domain in ModelSitePolicy.domainSuffixes) {
            assertFalse("http $domain", ModelSitePolicy.isAllowed(makeUrl("http", domain, "/")))
            assertFalse("prefix $domain", ModelSitePolicy.isAllowed(makeUrl("https", fakeSuffix + domain, "/")))
            assertFalse("suffix $domain", ModelSitePolicy.isAllowed(makeUrl("https", "$domain.$fakeSuffix.test", "/")))
            assertFalse("userinfo $domain", ModelSitePolicy.isAllowed(makeUrl("https", "$domain@$fakeSuffix.test", "/")))
            assertFalse("empty userinfo $domain", ModelSitePolicy.isAllowed(makeUrl("https", "@$domain", "/")))
            assertFalse("port 8443 $domain", ModelSitePolicy.isAllowed(makeUrl("https", "$domain:8443", "/")))
            assertFalse("port 80 $domain", ModelSitePolicy.isAllowed(makeUrl("https", "$domain:80", "/")))
            assertFalse("ftp $domain", ModelSitePolicy.isAllowed(makeUrl("ftp", domain, "/")))
        }
        assertFalse(ModelSitePolicy.isAllowed(""))
        assertFalse(ModelSitePolicy.isAllowed("data:text/html,hi"))
        assertFalse(ModelSitePolicy.isAllowed(makeUrl("https", listOf("127", "0", "0", "1").joinToString("."), "/")))
        assertFalse(ModelSitePolicy.isAllowed(makeUrl("https", listOf("192", "168", "1", "10").joinToString("."), "/")))
        assertFalse(ModelSitePolicy.isAllowed(makeUrl("https", "[::1]", "/")))
    }

    @Test
    fun downloadPolicy() {
        val allowedPage = makeUrl("https", "www.printables.com", "/model/123/files")
        val blockedPage = makeUrl("https", "$fakeSuffix.test", "/page")

        assertTrue(ModelSitePolicy.isDownloadAllowed(makeUrl("https", "files.printables.com", "/a.3mf"), allowedPage))
        assertTrue(ModelSitePolicy.isDownloadAllowed("blob:" + makeUrl("https", "www.printables.com", "/abc-123"), allowedPage))
        assertTrue(ModelSitePolicy.isDownloadAllowed("data:application/octet-stream;base64,AA==", allowedPage))
        assertFalse(ModelSitePolicy.isDownloadAllowed(makeUrl("https", "$fakeSuffix.test", "/a.3mf"), allowedPage))
        assertFalse(ModelSitePolicy.isDownloadAllowed(makeUrl("https", "files.printables.com", "/a.3mf"), blockedPage))
        assertFalse(ModelSitePolicy.isDownloadAllowed("blob:" + makeUrl("https", "$fakeSuffix.test", "/abc"), blockedPage))
    }
}
