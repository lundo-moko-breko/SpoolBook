package app.spoolbook.phone

import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.net.InetAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket

class HubTrustTest {
    private val https = "https" + "://"

    @Before
    fun setUp() {
        HubTrust.forgetAll()
    }

    @After
    fun tearDown() {
        HubTrust.forgetAll()
    }

    @Test
    fun firstConnectionPinningRequiresExplicitPairingFlow() {
        val caA = TestPki.createCa("SpoolBook Test CA A")
        val leafA = TestPki.createLeaf("127.0.0.1", caA)
        val chainA = arrayOf(leafA.cert, caA.cert)

        // Without beginPairing(), an unpinned Hub CA must be refused.
        assertEquals(HubTrust.Verdict.REFUSED, HubTrust.check(chainA, "127.0.0.1"))

        // During pairing, the Hub CA is pinned once.
        HubTrust.beginPairing()
        assertEquals(HubTrust.Verdict.TRUSTED, HubTrust.check(chainA, "127.0.0.1"))

        // Subsequent connections with the same CA succeed without beginPairing().
        assertEquals(HubTrust.Verdict.TRUSTED, HubTrust.check(chainA, "127.0.0.1"))

        // A different CA is refused.
        val caB = TestPki.createCa("SpoolBook Test CA B")
        val leafB = TestPki.createLeaf("127.0.0.1", caB)
        val chainB = arrayOf(leafB.cert, caB.cert)
        assertEquals(HubTrust.Verdict.REFUSED, HubTrust.check(chainB, "127.0.0.1"))

        // After forgetAll(), first-contact pinning is disabled again until beginPairing().
        HubTrust.forgetAll()
        assertEquals(HubTrust.Verdict.REFUSED, HubTrust.check(chainA, "127.0.0.1"))
    }

    @Test
    fun pairingLinkCaPrefixRefusesMismatchAndPinsMatch() {
        val caA = TestPki.createCa("SpoolBook Test CA A")
        val leafA = TestPki.createLeaf("127.0.0.1", caA)
        val chainA = arrayOf(leafA.cert, caA.cert)
        val fpA = java.security.MessageDigest.getInstance("SHA-256")
            .digest(caA.cert.encoded)
            .joinToString("") { "%02x".format(it) }
        val prefixA = fpA.take(32)

        val caB = TestPki.createCa("SpoolBook Test CA B")
        val leafB = TestPki.createLeaf("127.0.0.1", caB)
        val chainB = arrayOf(leafB.cert, caB.cert)

        HubTrust.beginPairing(expectedCaPrefix = prefixA)
        val wrong = HubTrust.checkDetailed(chainB, "127.0.0.1", requirePinnedCA = false)
        assertEquals(HubTrust.Verdict.REFUSED, wrong.verdict)
        assertTrue(wrong.detail.contains("doesn't match", ignoreCase = true))
        assertEquals(false, HubTrust.hasPinnedCA())

        val right = HubTrust.checkDetailed(chainA, "127.0.0.1", requirePinnedCA = false)
        assertEquals(HubTrust.Verdict.TRUSTED, right.verdict)
        assertTrue(right.matchedPinnedCA)
        assertTrue(HubTrust.hasPinnedCA())

        val strictA = HubTrust.checkDetailed(chainA, "127.0.0.1", requirePinnedCA = true)
        assertEquals(HubTrust.Verdict.TRUSTED, strictA.verdict)
        assertTrue(strictA.matchedPinnedCA)
        val strictB = HubTrust.checkDetailed(chainB, "127.0.0.1", requirePinnedCA = true)
        assertEquals(HubTrust.Verdict.REFUSED, strictB.verdict)
    }

    @Test
    fun trustManagerWithoutHostRefusesSelfSignedHubCa() {
        val ca = TestPki.createCa("SpoolBook Test CA")
        val leaf = TestPki.createLeaf("127.0.0.1", ca)
        val tm = HubTrust.hubTrustManager()
        try {
            tm.checkServerTrusted(arrayOf(leaf.cert, ca.cert), "RSA")
            fail("Expected CertificateException when no host is supplied for self-signed Hub CA")
        } catch (_: CertificateException) {
            // Expected: fails closed to system roots.
        }
    }

    @Test
    fun okHttpClientRefusesWrongCaAtTlsLayer() {
        val caA = TestPki.createCa("Paired Hub CA")
        val leafA = TestPki.createLeaf("127.0.0.1", caA)
        HubTrust.beginPairing()
        assertEquals(HubTrust.Verdict.TRUSTED, HubTrust.check(arrayOf(leafA.cert, caA.cert), "127.0.0.1"))

        // Spin up a local TLS server presenting a certificate signed by an untrusted CA-B.
        val caB = TestPki.createCa("Rogue Hub CA")
        val leafB = TestPki.createLeaf("127.0.0.1", caB)

        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setKeyEntry("server", leafB.keyPair.private, charArrayOf(), arrayOf(leafB.cert, caB.cert))
        }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
            init(ks, charArrayOf())
        }
        val serverCtx = SSLContext.getInstance("TLS").apply {
            init(kmf.keyManagers, null, null)
        }
        val server = serverCtx.serverSocketFactory.createServerSocket(
            0,
            1,
            InetAddress.getByName("127.0.0.1"),
        ) as SSLServerSocket

        val serverThread = Thread {
            try {
                (server.accept() as SSLSocket).use { sock ->
                    sock.soTimeout = 3000
                    sock.startHandshake()
                    sock.outputStream.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK".toByteArray())
                    sock.outputStream.flush()
                }
            } catch (_: Exception) {
                // Expected when client aborts TLS handshake.
            }
        }
        serverThread.start()

        try {
            val client = HubTrust.okHttpClient(timeoutSeconds = 5)
            val req = Request.Builder().url("${https}127.0.0.1:${server.localPort}/api/hub").build()
            try {
                client.newCall(req).execute().use {
                    fail("Expected TLS refusal for wrong-CA server")
                }
            } catch (e: Exception) {
                assertTrue(
                    "Expected SSLHandshakeException or SSLPeerUnverifiedException, got ${e.javaClass.name}: ${e.message}",
                    e is SSLHandshakeException || e is SSLPeerUnverifiedException,
                )
            }
        } finally {
            server.close()
            serverThread.join(3000)
        }
    }

    @Test
    fun probeAllReturnsFastWinnerAndCancelsHangingServerUnderOneSecond() {
        val caA = TestPki.createCa("Fast Hub CA")
        val leafA = TestPki.createLeaf("127.0.0.1", caA)
        HubTrust.beginPairing()
        assertEquals(HubTrust.Verdict.TRUSTED, HubTrust.check(arrayOf(leafA.cert, caA.cert), "127.0.0.1"))

        val ks = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setKeyEntry("server", leafA.keyPair.private, charArrayOf(), arrayOf(leafA.cert, caA.cert))
        }
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
            init(ks, charArrayOf())
        }
        val serverCtx = SSLContext.getInstance("TLS").apply {
            init(kmf.keyManagers, null, null)
        }

        val fastServer = serverCtx.serverSocketFactory.createServerSocket(
            0,
            5,
            InetAddress.getByName("127.0.0.1"),
        ) as SSLServerSocket
        val fastThread = Thread {
            try {
                (fastServer.accept() as SSLSocket).use { sock ->
                    sock.soTimeout = 3000
                    sock.startHandshake()
                    val buf = ByteArray(1024)
                    sock.inputStream.read(buf)
                    val body = """{"name":"Test Hub","id":"hub-1","paired":true,"urls":[]}"""
                    val resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body"
                    sock.outputStream.write(resp.toByteArray())
                    sock.outputStream.flush()
                }
            } catch (_: Exception) {
            }
        }
        fastThread.start()

        val hangServer = java.net.ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
        val hangThread = Thread {
            try {
                hangServer.accept().use {
                    Thread.sleep(10_000)
                }
            } catch (_: Exception) {
            }
        }
        hangThread.start()

        try {
            val fastBase = "${https}127.0.0.1:${fastServer.localPort}"
            val hangBase = "${https}127.0.0.1:${hangServer.localPort}"

            val startNs = System.nanoTime()
            val summary = kotlinx.coroutines.runBlocking {
                HubProbe.probeAll(
                    bases = listOf(hangBase, fastBase),
                    token = "test-tok",
                    isPairing = false,
                    isOffline = false,
                    timeoutSeconds = 4,
                    primaryHeadStartMs = 0L,
                    callbackDispatcher = kotlinx.coroutines.Dispatchers.Unconfined,
                    onUpdate = {},
                )
            }
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000L

            assertEquals(fastBase, summary.winner)
            assertTrue(
                "Expected probeAll to cancel hanging server and finish in < 1000ms, took ${elapsedMs}ms",
                elapsedMs < 1000L,
            )
        } finally {
            fastServer.close()
            hangServer.close()
            hangThread.interrupt()
            fastThread.join(1000)
            hangThread.join(1000)
        }
    }
}

/** Minimal zero-dependency ASN.1 DER X.509 v3 certificate builder for JVM unit tests. */
private object TestPki {
    data class CertAndKey(val cert: X509Certificate, val keyPair: KeyPair)

    private var serialSeq = 1L

    fun createCa(cn: String): CertAndKey {
        val kp = genRsa()
        val cert = buildCert(
            subjectCn = cn,
            issuerCn = cn,
            subjectKey = kp.public.encoded,
            signerKey = kp.private,
            isCa = true,
            sanIp = null,
        )
        return CertAndKey(cert, kp)
    }

    fun createLeaf(ip: String, issuer: CertAndKey): CertAndKey {
        val kp = genRsa()
        val issuerCn = issuer.cert.subjectX500Principal.name.removePrefix("CN=")
        val cert = buildCert(
            subjectCn = ip,
            issuerCn = issuerCn,
            subjectKey = kp.public.encoded,
            signerKey = issuer.keyPair.private,
            isCa = false,
            sanIp = ip,
        )
        return CertAndKey(cert, kp)
    }

    private fun genRsa(): KeyPair =
        KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()

    private fun buildCert(
        subjectCn: String,
        issuerCn: String,
        subjectKey: ByteArray,
        signerKey: PrivateKey,
        isCa: Boolean,
        sanIp: String?,
    ): X509Certificate {
        val version = derTagged(0, derInteger(BigInteger.valueOf(2))) // v3
        val serial = derInteger(BigInteger.valueOf(serialSeq++))
        val sigAlg = derSequence(derOid(intArrayOf(1, 2, 840, 113549, 1, 1, 11)), derNull()) // sha256WithRSAEncryption
        val issuer = derName(issuerCn)
        val now = System.currentTimeMillis()
        val validity = derSequence(
            derUtcTime(Date(now - 3600_000L)),
            derUtcTime(Date(now + 86400_000L * 30)),
        )
        val subject = derName(subjectCn)

        val extList = mutableListOf<ByteArray>()
        // BasicConstraints (2.5.29.19)
        val bcValue = if (isCa) derSequence(derBoolean(true)) else derSequence()
        extList.add(derSequence(derOid(intArrayOf(2, 5, 29, 19)), derBoolean(true), derOctetString(bcValue)))
        if (sanIp != null) {
            // SubjectAltName (2.5.29.17), context tag 7 = iPAddress
            val ipBytes = InetAddress.getByName(sanIp).address
            val sanValue = derSequence(derContextPrimitive(7, ipBytes))
            extList.add(derSequence(derOid(intArrayOf(2, 5, 29, 17)), derOctetString(sanValue)))
        }
        val extensions = derTagged(3, derSequence(*extList.toTypedArray()))

        val tbs = derSequence(version, serial, sigAlg, issuer, validity, subject, subjectKey, extensions)
        val sig = Signature.getInstance("SHA256withRSA").apply {
            initSign(signerKey)
            update(tbs)
        }.sign()

        val certDer = derSequence(tbs, sigAlg, derBitString(sig))
        val cf = CertificateFactory.getInstance("X.509")
        return cf.generateCertificate(ByteArrayInputStream(certDer)) as X509Certificate
    }

    private fun derName(cn: String): ByteArray {
        val cnAttr = derSequence(derOid(intArrayOf(2, 5, 4, 3)), derUtf8String(cn))
        val rdn = derTag(0x31, cnAttr)
        return derSequence(rdn)
    }

    private fun derSequence(vararg parts: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        for (p in parts) out.write(p)
        return derTag(0x30, out.toByteArray())
    }

    private fun derTagged(tagNo: Int, content: ByteArray): ByteArray =
        derTag(0xA0 or tagNo, content)

    private fun derContextPrimitive(tagNo: Int, content: ByteArray): ByteArray =
        derTag(0x80 or tagNo, content)

    private fun derInteger(value: BigInteger): ByteArray =
        derTag(0x02, value.toByteArray())

    private fun derBoolean(value: Boolean): ByteArray =
        derTag(0x01, byteArrayOf(if (value) 0xFF.toByte() else 0x00))

    private fun derNull(): ByteArray = byteArrayOf(0x05, 0x00)

    private fun derOctetString(bytes: ByteArray): ByteArray = derTag(0x04, bytes)

    private fun derUtf8String(s: String): ByteArray = derTag(0x0C, s.toByteArray(Charsets.UTF_8))

    private fun derBitString(bytes: ByteArray): ByteArray {
        val body = ByteArray(bytes.size + 1)
        body[0] = 0
        System.arraycopy(bytes, 0, body, 1, bytes.size)
        return derTag(0x03, body)
    }

    private fun derUtcTime(date: Date): ByteArray {
        val fmt = SimpleDateFormat("yyMMddHHmmss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        return derTag(0x17, fmt.format(date).toByteArray(Charsets.US_ASCII))
    }

    private fun derOid(arcs: IntArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(arcs[0] * 40 + arcs[1])
        for (i in 2 until arcs.size) {
            var v = arcs[i]
            val stack = IntArray(5)
            var n = 0
            stack[n++] = v and 0x7F
            v = v ushr 7
            while (v > 0) {
                stack[n++] = (v and 0x7F) or 0x80
                v = v ushr 7
            }
            for (j in n - 1 downTo 0) out.write(stack[j])
        }
        return derTag(0x06, out.toByteArray())
    }

    private fun derTag(tag: Int, body: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(tag)
        val len = body.size
        when {
            len < 0x80 -> out.write(len)
            len < 0x100 -> {
                out.write(0x81)
                out.write(len)
            }
            else -> {
                out.write(0x82)
                out.write((len ushr 8) and 0xFF)
                out.write(len and 0xFF)
            }
        }
        out.write(body)
        return out.toByteArray()
    }
}
