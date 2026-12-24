package app.spoolbook.phone

import android.content.Context
import android.net.http.SslCertificate
import android.os.Build
import android.util.Log
import okhttp3.OkHttpClient
import java.io.ByteArrayInputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertPathValidator
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.PKIXParameters
import java.security.cert.TrustAnchor
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedTrustManager
import javax.net.ssl.X509TrustManager

/** Thrown by [HubTrust] when a server's certificate is explicitly refused (CA/host mismatch). */
class HubCertificateRefusedException(val detail: String) : CertificateException(detail)

/**
 * Mirrors ios/SpoolBook/HubTrust.swift.
 *
 * The Hub signs its HTTPS certificate with its own certificate authority (CA).
 * The app remembers that CA's SHA-256 fingerprint only during an explicit pairing
 * flow ([beginPairing]), and from then on only trusts certificates signed by that
 * same CA at any of the Hub's addresses. Nothing needs to be installed on the phone.
 */
object HubTrust {
    enum class Verdict { TRUSTED, SYSTEM, REFUSED }

    data class CheckResult(
        val verdict: Verdict,
        val detail: String,
        val matchedPinnedCA: Boolean = false,
    )

    private const val TAG = "SpoolBook.Trust"

    @Volatile
    var lastDetail: String? = null
        private set

    @Volatile
    private var allowPairingPin: Boolean = false

    @Volatile
    private var expectedPairingCaPrefix: String? = null

    @Volatile
    private var pairingServerId: String? = null

    /** In-memory pin fallback used only when [ServerStore] hasn't been initialized (JVM unit tests). */
    @Volatile
    private var memoryPin: String? = null

    fun init(@Suppress("UNUSED_PARAMETER") context: Context) {
        // Pinned CA lives in ServerStore (migrated at startup by ServerStore.init).
    }

    /**
     * Enables first-connection CA pinning for a freshly scanned/pasted pairing link.
     * When [expectedCaPrefix] is present (from `&ca=<hex>`), the server's root CA SHA-256
     * MUST start with that prefix or the connection is refused.
     */
    fun beginPairing(expectedCaPrefix: String? = null, serverId: String? = ServerStore.activeServerId) {
        allowPairingPin = true
        expectedPairingCaPrefix = expectedCaPrefix?.trim()?.lowercase()?.ifEmpty { null }
        pairingServerId = serverId
    }

    fun hasPinnedCA(serverId: String? = null): Boolean = currentPin(serverId) != null

    fun forget(serverId: String) {
        if (pairingServerId == serverId) {
            allowPairingPin = false
            expectedPairingCaPrefix = null
            pairingServerId = null
        }
        ServerStore.setPinnedCA(serverId, null)
        lastDetail = null
    }

    fun forgetAll() {
        allowPairingPin = false
        expectedPairingCaPrefix = null
        pairingServerId = null
        memoryPin = null
        ServerStore.setActivePinnedCA(null)
        lastDetail = null
    }

    internal fun currentPin(serverId: String? = null): String? =
        if (ServerStore.isInitialized()) {
            if (serverId != null) ServerStore.server(serverId)?.pinnedCA else ServerStore.activePinnedCA()
        } else {
            memoryPin
        }

    /** Pins the CA of the first address that passed every check; false if another CA got there first. */
    @Synchronized
    private fun pinOnce(fingerprint: String, serverId: String?): Boolean {
        val ok = if (ServerStore.isInitialized()) {
            if (serverId != null) {
                ServerStore.pinServerIfAbsent(serverId, fingerprint).also { pinned ->
                    if (pinned) ServerStore.mergeDuplicateByCA(serverId, fingerprint)
                }
            } else {
                ServerStore.pinActiveIfAbsent(fingerprint).also { pinned ->
                    val activeId = ServerStore.activeServerId
                    if (pinned && activeId != null) ServerStore.mergeDuplicateByCA(activeId, fingerprint)
                }
            }
        } else {
            if (memoryPin == null) memoryPin = fingerprint
            memoryPin == fingerprint
        }
        if (ok && (serverId == null || pairingServerId == serverId)) {
            allowPairingPin = false
            expectedPairingCaPrefix = null
            pairingServerId = null
        }
        return ok
    }

    /** Backward-compatible verdict-only check. */
    fun check(
        chain: Array<X509Certificate>,
        host: String,
        allowPin: Boolean = allowPairingPin,
        requirePinnedCA: Boolean = hasPinnedCA(),
        expectedCaPrefix: String? = expectedPairingCaPrefix,
    ): Verdict = checkDetailed(
        chain = chain,
        host = host,
        allowPin = allowPin,
        requirePinnedCA = requirePinnedCA,
        expectedCaPrefix = expectedCaPrefix,
    ).verdict

    /**
     * Evaluates a server certificate chain and returns both verdict and per-request detail.
     *
     * Security rule: once a CA is pinned (or when [requirePinnedCA] is true, or a pairing link
     * specified `&ca=`), the last certificate in the chain MUST be the pinned/expected CA,
     * even if the Android system already trusts the presented certificate.
     */
    fun checkDetailed(
        chain: Array<X509Certificate>,
        host: String,
        allowPin: Boolean = allowPairingPin,
        requirePinnedCA: Boolean = hasPinnedCA(),
        expectedCaPrefix: String? = expectedPairingCaPrefix,
        serverId: String? = null,
        pinnedOverride: String? = null,
    ): CheckResult {
        if (chain.isEmpty()) {
            val d = "server sent an empty certificate chain"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        val canPinForServer = allowPin && (serverId == null || pairingServerId == null || pairingServerId == serverId)
        val pinned = pinnedOverride ?: currentPin(serverId)
        val normalizedExpected = (if (canPinForServer) expectedCaPrefix else null)?.trim()?.lowercase()?.ifEmpty { null }
        val enforcePinnedOrExpected = requirePinnedCA || pinned != null || normalizedExpected != null

        // 1. System-trusted certs are only accepted during legacy pairing without &ca= and without a pinned CA.
        if (!enforcePinnedOrExpected) {
            try {
                systemTrustManager().checkServerTrusted(chain, "RSA")
                if (matchesHost(chain[0], host)) {
                    val d = "trusted by the system"
                    lastDetail = d
                    return CheckResult(Verdict.SYSTEM, d, matchedPinnedCA = false)
                }
            } catch (e: Exception) {
                lastDetail = "system: ${e.message ?: "untrusted"}"
            }
        }

        // 2. Require the Hub's root CA to accompany the leaf certificate (chain length >= 2).
        if (chain.size < 2) {
            val d = "the Hub didn't send its CA with its certificate"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        val root = chain.last()
        val fingerprint = sha256Hex(root.encoded)
        if (pinned == null && (!canPinForServer || requirePinnedCA)) {
            val d = "no paired Hub CA (pair again to trust this server)"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }
        if (pinned != null && !pinned.equals(fingerprint, ignoreCase = true)) {
            val d = "CA ${fingerprint.take(12)} isn't the paired one (${pinned.take(12)})"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }
        if (pinned == null && normalizedExpected != null && !fingerprint.lowercase().startsWith(normalizedExpected)) {
            val d = "CA ${fingerprint.take(12)} doesn't match pairing link (${normalizedExpected.take(12)})"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        // 3. Verify the leaf certificate is actually signed by that root CA and matches the host.
        try {
            val cf = CertificateFactory.getInstance("X.509")
            val certPath = cf.generateCertPath(chain.dropLast(1))
            val params = PKIXParameters(setOf(TrustAnchor(root, null))).apply {
                isRevocationEnabled = false
            }
            CertPathValidator.getInstance("PKIX").validate(certPath, params)
            if (!matchesHost(chain[0], host)) {
                val d = "certificate doesn't match host $host"
                lastDetail = d
                return CheckResult(Verdict.REFUSED, d)
            }
        } catch (e: Exception) {
            val d = "with the Hub's CA: ${e.message ?: "untrusted"}"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        if (pinned == null && !pinOnce(fingerprint, serverId)) {
            val d = "another address of this Hub answered with a different CA"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }
        val d = "trusted with the Hub's CA ${fingerprint.take(12)}"
        lastDetail = d
        return CheckResult(Verdict.TRUSTED, d, matchedPinnedCA = true)
    }

    /**
     * Verifies a WebView SSL error by fetching the full server certificate chain
     * for [host]:[port], confirming it matches [webViewCert], and checking [HubTrust.checkDetailed].
     */
    fun verifyWebViewSslError(
        host: String,
        port: Int,
        webViewCert: SslCertificate?,
        requirePinnedCA: Boolean = hasPinnedCA(),
        serverId: String? = null,
        pinnedOverride: String? = null,
    ): CheckResult {
        val targetPort = if (port > 0) port else 443
        var capturedChain: Array<X509Certificate>? = null
        try {
            val captureTm = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
                override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                    capturedChain = chain
                }
                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
            val ctx = SSLContext.getInstance("TLS")
            ctx.init(null, arrayOf<TrustManager>(captureTm), null)
            (ctx.socketFactory.createSocket() as SSLSocket).use { socket ->
                socket.connect(InetSocketAddress(host, targetPort), 5000)
                socket.soTimeout = 5000
                socket.startHandshake()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Chain fetch for $host:$targetPort failed: ${e.message}")
            val d = "couldn't inspect certificate chain: ${e.message}"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        val chain = capturedChain ?: run {
            val d = "no certificate chain received from $host"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        val leafFromWebView = extractX509(webViewCert)
        if (leafFromWebView != null && !leafFromWebView.encoded.contentEquals(chain[0].encoded)) {
            val d = "leaf certificate changed between WebView and verification"
            lastDetail = d
            return CheckResult(Verdict.REFUSED, d)
        }

        return checkDetailed(
            chain,
            host,
            requirePinnedCA = requirePinnedCA,
            serverId = serverId,
            pinnedOverride = pinnedOverride,
        )
    }

    /** Builds an OkHttpClient configured to enforce [HubTrust] inside the TLS trust manager itself. */
    fun okHttpClient(
        timeoutSeconds: Long = 15,
        requirePinnedCA: Boolean = hasPinnedCA(),
        serverId: String? = null,
        pinnedOverride: String? = null,
    ): OkHttpClient {
        val tm = hubTrustManager(
            requirePinnedCA = requirePinnedCA,
            serverId = serverId,
            pinnedOverride = pinnedOverride,
        )
        val ctx = SSLContext.getInstance("TLS")
        ctx.init(null, arrayOf<TrustManager>(tm), null)
        val verifier = HostnameVerifier { hostname, session ->
            val certs = runCatching { session.peerCertificates.filterIsInstance<X509Certificate>().toTypedArray() }
                .getOrElse { return@HostnameVerifier false }
            val mustMatchPin = requirePinnedCA || pinnedOverride != null || hasPinnedCA(serverId) || (expectedPairingCaPrefix != null && (serverId == null || pairingServerId == serverId))
            val result = checkDetailed(
                certs,
                hostname,
                requirePinnedCA = requirePinnedCA,
                serverId = serverId,
                pinnedOverride = pinnedOverride,
            )
            if (mustMatchPin) {
                result.verdict == Verdict.TRUSTED && result.matchedPinnedCA
            } else {
                result.verdict == Verdict.TRUSTED || result.verdict == Verdict.SYSTEM
            }
        }
        return OkHttpClient.Builder()
            .sslSocketFactory(ctx.socketFactory, tm)
            .hostnameVerifier(verifier)
            .connectTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .readTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .writeTimeout(timeoutSeconds, TimeUnit.SECONDS)
            .build()
    }

    /**
     * An [X509ExtendedTrustManager] that enforces [HubTrust.checkDetailed] directly during the TLS
     * handshake so callers cannot accidentally trust an arbitrary CA even without a custom
     * [HostnameVerifier].
     */
    internal fun hubTrustManager(
        requirePinnedCA: Boolean = false,
        serverId: String? = null,
        pinnedOverride: String? = null,
    ): X509ExtendedTrustManager =
        object : X509ExtendedTrustManager() {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
                systemTrustManager().checkClientTrusted(chain, authType)
            }

            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String, socket: Socket) {
                systemTrustManager().checkClientTrusted(chain, authType)
            }

            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String, engine: SSLEngine) {
                systemTrustManager().checkClientTrusted(chain, authType)
            }

            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                systemTrustManager().checkServerTrusted(chain, authType)
            }

            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, socket: Socket) {
                val host = (socket as? SSLSocket)?.handshakeSession?.peerHost
                    ?: (socket.remoteSocketAddress as? InetSocketAddress)?.hostString
                    ?: socket.inetAddress?.hostName
                enforceTrusted(chain, host)
            }

            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, engine: SSLEngine) {
                val host = engine.handshakeSession?.peerHost ?: engine.peerHost
                enforceTrusted(chain, host)
            }

            override fun getAcceptedIssuers(): Array<X509Certificate> = systemTrustManager().acceptedIssuers

            private fun enforceTrusted(chain: Array<X509Certificate>, host: String?) {
                if (host.isNullOrBlank()) {
                    throw HubCertificateRefusedException("Peer host unavailable for Hub CA verification")
                }
                val result = checkDetailed(
                    chain,
                    host,
                    requirePinnedCA = requirePinnedCA,
                    serverId = serverId,
                    pinnedOverride = pinnedOverride,
                )
                if (result.verdict == Verdict.REFUSED || (requirePinnedCA && !result.matchedPinnedCA)) {
                    throw HubCertificateRefusedException(result.detail)
                }
            }
        }

    private fun systemTrustManager(): X509TrustManager {
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        factory.init(null as KeyStore?)
        return factory.trustManagers.filterIsInstance<X509TrustManager>().first()
    }

    private fun extractX509(cert: SslCertificate?): X509Certificate? {
        if (cert == null) return null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return cert.x509Certificate
        }
        val bundle = SslCertificate.saveState(cert)
        val bytes = bundle.getByteArray("x509-certificate") ?: return null
        return runCatching {
            CertificateFactory.getInstance("X.509")
                .generateCertificate(ByteArrayInputStream(bytes)) as? X509Certificate
        }.getOrNull()
    }

    internal fun matchesHost(cert: X509Certificate, host: String): Boolean {
        val normalized = host.trim().lowercase().removePrefix("[").removeSuffix("]")
        val sans = runCatching { cert.subjectAlternativeNames }.getOrNull() ?: emptyList()
        for (san in sans) {
            if (san.size < 2) continue
            val type = san[0] as? Int ?: continue
            val value = (san[1] as? String)?.lowercase() ?: continue
            if (type == 7 && value == normalized) return true
            if (type == 2 && matchDnsPattern(value, normalized)) return true
        }
        return false
    }

    private fun matchDnsPattern(pattern: String, host: String): Boolean {
        if (pattern == host) return true
        if (pattern.startsWith("*.")) {
            val suffix = pattern.drop(1)
            val idx = host.indexOf('.')
            if (idx > 0 && host.substring(idx) == suffix) return true
        }
        return false
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    const val REFUSED_PAGE = """
    <h2>This isn't the SpoolBook you paired with</h2>
    <p>The computer at this address has a different certificate than when you paired. That happens if SpoolBook was reinstalled or its keychain item was reset, or if something else is answering at this address.</p>
    <p>If you know why, pair again with a fresh code from the computer.</p>
    """
}
