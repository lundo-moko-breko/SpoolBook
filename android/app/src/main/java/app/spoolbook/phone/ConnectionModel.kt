package app.spoolbook.phone

import java.net.URI

/**
 * Pure connection-probing state, reason classification, backoff schedule,
 * generation-based stale-update filtering, and diagnostic formatting.
 * Mirrors ios/SpoolBook/ConnectionModel.swift.
 */
sealed class AddressProbeState {
    data object Trying : AddressProbeState()
    data class Answered(
        val name: String? = null,
        val urls: List<String> = emptyList(),
        val paired: Boolean = true,
    ) : AddressProbeState()
    data object Removed : AddressProbeState()
    data object Offline : AddressProbeState()
    data object LocalNetworkDenied : AddressProbeState()
    data object DnsNotFound : AddressProbeState()
    data class CertMismatch(val detail: String) : AddressProbeState()
    data object TimedOut : AddressProbeState()
    data object Refused : AddressProbeState()
    data class HttpError(val code: Int) : AddressProbeState()
    data class Other(val message: String) : AddressProbeState()

    val isTerminal: Boolean
        get() = this !is Trying

    fun shortLabel(): String = when (this) {
        is Trying -> "Trying…"
        is Answered -> "Answered"
        is Removed -> "Phone removed"
        is Offline -> "Offline"
        is LocalNetworkDenied -> "Local Network off"
        is DnsNotFound -> "Name not found"
        is CertMismatch -> "Wrong certificate"
        is TimedOut -> "Timed out"
        is Refused -> "No answer"
        is HttpError -> "Error $code"
        is Other -> "Couldn't connect"
    }
}

data class AddressProbeResult(
    val address: String,
    val state: AddressProbeState,
    val detail: String? = null,
)

enum class ConnectionReason {
    OFFLINE,
    LOCAL_NETWORK_DENIED,
    DNS_NOT_FOUND_WITH_IP,
    DNS_NOT_FOUND,
    NO_ANSWER,
    CERT_MISMATCH,
    PHONE_REMOVED,
}

data class ConnectionCopy(
    val title: String,
    val message: String,
    val allowAutoRetry: Boolean,
)

/**
 * Guards live probe row updates against stale/cancelled searches overwriting a newer search.
 */
class ProbeUpdateGuard {
    var activeGeneration: Int = 0
        private set

    fun beginNext(): Int {
        activeGeneration++
        return activeGeneration
    }

    fun cancelActive() {
        activeGeneration++
    }

    fun shouldAccept(generation: Int, isCancelled: Boolean): Boolean =
        !isCancelled && generation == activeGeneration
}

object ConnectionModel {
    val HELP_AWAY_FROM_HOME_URL: String = "https" + "://spoolbook.net/help/away-from-home-tailscale"
    const val ACTIONS_REVEAL_DELAY_MS = 4_000L
    const val FOREGROUND_PING_INTERVAL_MS = 15_000L
    const val RECONNECTING_MISS_THRESHOLD = 2

    private val BACKOFF_SECONDS = intArrayOf(2, 5, 15, 30)
    private const val CERT_MISMATCH_RETRY_SECONDS = 30

    /**
     * Returns the retry wait in seconds for zero-based attempt index:
     * - 2, 5, 15, then 30 for normal failures
     * - 30 for [ConnectionReason.CERT_MISMATCH] (keeps retrying in case the phone returns to home Wi-Fi)
     */
    fun retryDelaySeconds(attempt: Int, reason: ConnectionReason = ConnectionReason.NO_ANSWER): Int {
        if (reason == ConnectionReason.CERT_MISMATCH) return CERT_MISMATCH_RETRY_SECONDS
        if (attempt <= 0) return BACKOFF_SECONDS[0]
        return BACKOFF_SECONDS[minOf(attempt, BACKOFF_SECONDS.lastIndex)]
    }

    /** Classifies the overall failure reason from per-address probe outcomes. */
    fun classify(
        results: List<AddressProbeResult>,
        isOffline: Boolean = false,
        localNetworkDenied: Boolean = false,
    ): ConnectionReason {
        if (results.any { it.state is AddressProbeState.Removed }) {
            return ConnectionReason.PHONE_REMOVED
        }

        val hasCertMismatch = results.any { it.state is AddressProbeState.CertMismatch }
        val hasUnreachable = results.any {
            it.state is AddressProbeState.TimedOut ||
                it.state is AddressProbeState.Refused ||
                it.state is AddressProbeState.DnsNotFound ||
                it.state is AddressProbeState.Offline ||
                it.state is AddressProbeState.LocalNetworkDenied
        }
        // Only show the red Reset-first cert screen when every answering address was refused
        // and no other address timed out, was refused a connection, or wasn't found.
        if (hasCertMismatch && !hasUnreachable) {
            return ConnectionReason.CERT_MISMATCH
        }

        if (isOffline || (results.isNotEmpty() && results.all { it.state is AddressProbeState.Offline })) {
            return ConnectionReason.OFFLINE
        }
        if (localNetworkDenied || results.any { it.state is AddressProbeState.LocalNetworkDenied }) {
            return ConnectionReason.LOCAL_NETWORK_DENIED
        }
        if (results.any { it.state is AddressProbeState.DnsNotFound }) {
            val triedIp = results.any { isIpAddress(extractHost(it.address)) }
            return if (triedIp) {
                ConnectionReason.DNS_NOT_FOUND_WITH_IP
            } else {
                ConnectionReason.DNS_NOT_FOUND
            }
        }
        return ConnectionReason.NO_ANSWER
    }

    /**
     * When a private IP on another network answers with a different certificate while other
     * addresses timed out or weren't found, returns a calm explanatory note for the normal screen.
     */
    fun otherNetworkCertNote(results: List<AddressProbeResult>, reason: ConnectionReason): String? {
        if (reason == ConnectionReason.CERT_MISMATCH || reason == ConnectionReason.PHONE_REMOVED) return null
        val certAddr = results.firstOrNull { it.state is AddressProbeState.CertMismatch }?.address ?: return null
        return "Another device answered at ${displayAddress(certAddr)}. That's normal on a different network."
    }

    fun copyFor(reason: ConnectionReason): ConnectionCopy = when (reason) {
        ConnectionReason.OFFLINE -> ConnectionCopy(
            title = "You're offline",
            message = "This phone has no network connection. Turn on Wi-Fi or mobile data, then try again.",
            allowAutoRetry = true,
        )
        ConnectionReason.LOCAL_NETWORK_DENIED -> ConnectionCopy(
            title = "Local Network is off",
            message = "SpoolBook isn't allowed on your local network. Turn on Local Network for SpoolBook in Settings, then try again.",
            allowAutoRetry = true,
        )
        ConnectionReason.DNS_NOT_FOUND_WITH_IP -> ConnectionCopy(
            title = "Can't reach your SpoolBook",
            message = "The Hub's name couldn't be found, and its IP address didn't answer either. Make sure this phone is on the same network as your computer.",
            allowAutoRetry = true,
        )
        ConnectionReason.DNS_NOT_FOUND -> ConnectionCopy(
            title = "Can't find your SpoolBook",
            message = "The Hub's name couldn't be found on this network. Make sure this phone is on the same network as your computer.",
            allowAutoRetry = true,
        )
        ConnectionReason.NO_ANSWER -> ConnectionCopy(
            title = "Can't reach your SpoolBook",
            message = "Nothing answered. Your computer may be off or asleep, or Hub sharing may be turned off in SpoolBook.",
            allowAutoRetry = true,
        )
        ConnectionReason.CERT_MISMATCH -> ConnectionCopy(
            title = "This isn't the SpoolBook you paired with",
            message = "The computer at this address has a different certificate than when you paired. That happens if SpoolBook was reinstalled or its keychain item was reset, or if something else is answering at this address. If you know why, reset the connection and pair again with a fresh code.",
            allowAutoRetry = true,
        )
        ConnectionReason.PHONE_REMOVED -> ConnectionCopy(
            title = "This phone was removed",
            message = "Your SpoolBook Hub answered, but this phone is no longer paired with it. Reset the connection and pair again with a fresh code from your computer.",
            allowAutoRetry = false,
        )
    }

    fun formatDetails(
        results: List<AddressProbeResult>,
        certDetail: String? = null,
        extraLines: List<String> = emptyList(),
    ): String {
        val out = mutableListOf<String>()
        for (r in results) {
            val detail = r.detail?.takeIf { it.isNotBlank() } ?: r.state.shortLabel()
            out.add("${displayAddress(r.address)}: $detail")
        }
        if (!certDetail.isNullOrBlank()) {
            out.add("Certificate check: $certDetail")
        }
        out.addAll(extraLines.filter { it.isNotBlank() })
        return out.joinToString("\n")
    }

    fun displayAddress(origin: String): String =
        origin.removePrefix("https" + "://").removePrefix("http" + "://").removeSuffix("/")

    fun extractHost(origin: String): String {
        val trimmed = origin.trim()
        val withScheme = if (trimmed.contains("://")) trimmed else "https" + "://$trimmed"
        val uri = runCatching { URI(withScheme) }.getOrNull()
        val rawHost = uri?.host ?: return ""
        return rawHost.removePrefix("[").removeSuffix("]")
    }

    fun isIpAddress(host: String): Boolean {
        val h = host.trim().removePrefix("[").removeSuffix("]")
        if (h.isEmpty()) return false
        val parts = h.split(".")
        if (parts.size == 4 && parts.all { p ->
                p.isNotEmpty() && p.all { it.isDigit() } && (p.toIntOrNull() in 0..255)
            }
        ) {
            return true
        }
        if (h.contains(":") && h.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' || it == ':' || it == '.' }) {
            return true
        }
        return false
    }
}
