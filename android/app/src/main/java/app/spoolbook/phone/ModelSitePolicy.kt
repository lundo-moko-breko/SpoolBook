package app.spoolbook.phone

import java.net.URI

/**
 * Pure allow-list policy for the in-app model-site sheet ([SiteSheet]).
 *
 * Kept in lockstep with `ios/SpoolBook/ModelSitePolicy.swift` and `app/src/modelSitePolicy.ts`.
 * Nothing the web page sends can widen this list.
 */
object ModelSitePolicy {
    /** Domains allowed as exact host or any subdomain (`host == d || host.endsWith(".$d")`). */
    val domainSuffixes: Set<String> = setOf(
        "makerworld.com",
        "bambulab.com",
        "printables.com",
        "thingiverse.com",
        "thangs.com",
        "cults3d.com",
        "myminifactory.com",
    )

    /** Hosts allowed as exact match only (download CDNs and shared sign-in hosts). */
    val exactHosts: Set<String> = setOf(
        "makerworld.bblmw.com",
        "public-cdn.bblmw.com",
        "account.prusa3d.com",
        "accounts.google.com",
        "appleid.apple.com",
        "www.facebook.com",
        "m.facebook.com",
        "github.com",
    )

    const val BLOCKED_MESSAGE = "SpoolBook only opens model sites here."

    /**
     * Returns true only for HTTPS URLs on allowed model-site, download, or sign-in hosts.
     * Refuses userinfo (`@`), non-443 ports, and IP literals.
     */
    fun isAllowed(raw: String?): Boolean {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return false
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        if (!uri.rawUserInfo.isNullOrEmpty() || hasRawUserInfo(trimmed)) return false
        val port = uri.port
        if (port != -1 && port != 443) return false
        var host = uri.host?.lowercase().orEmpty()
        if (host.isEmpty()) return false
        if (host.endsWith(".")) {
            host = host.dropLast(1)
        }
        if (host.isEmpty()) return false
        if (isIpAddressLiteral(host)) return false
        if (host in exactHosts) return true
        return domainSuffixes.any { domain ->
            host == domain || host.endsWith(".$domain")
        }
    }

    /** Downloads may only start from an allowed page. `blob:` and `data:` keep working. */
    fun isDownloadAllowed(downloadUrl: String?, pageUrl: String?): Boolean {
        if (!isAllowed(pageUrl)) return false
        val trimmed = downloadUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        val scheme = trimmed.substringBefore(":", missingDelimiterValue = "").lowercase()
        if (scheme == "blob" || scheme == "data") return true
        return isAllowed(trimmed)
    }

    private fun hasRawUserInfo(raw: String): Boolean {
        val schemeEnd = raw.indexOf("://")
        if (schemeEnd < 0) return false
        val rest = raw.substring(schemeEnd + 3)
        val authorityEnd = rest.indexOfFirst { it == '/' || it == '?' || it == '#' }
            .let { if (it < 0) rest.length else it }
        return rest.substring(0, authorityEnd).contains('@')
    }

    internal fun isIpAddressLiteral(host: String): Boolean {
        if (host.contains(':') || host.contains('[') || host.contains(']')) return true
        val parts = host.split('.')
        if (parts.size != 4) return false
        return parts.all { part ->
            part.isNotEmpty() && part.length <= 3 && part.all { it in '0'..'9' } &&
                (part.toIntOrNull()?.let { it in 0..255 } == true)
        }
    }
}
