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
    )

    private val facebookPaths = listOf("/login", "/login.php", "/dialog", "/checkpoint", "/privacy/consent", "/two_step_verification", "/recover", "/oidc", "/oauth", "/unified/login_via")

    /** Shared sign-in providers: only their sign-in pages, or the whole of Facebook and GitHub would open in the app. */
    val signInPaths: Map<String, List<String>> = mapOf(
        "www.facebook.com" to facebookPaths,
        "m.facebook.com" to facebookPaths,
        "github.com" to listOf("/login", "/session", "/sessions", "/password_reset"),
    )

    /** Files the Vault takes. */
    private val modelTypes = setOf("3mf", "stl", "obj", "step", "stp", "zip")

    const val BLOCKED_MESSAGE = "SpoolBook only opens model sites here."

    /**
     * Returns true only for HTTPS URLs on allowed model-site, download, or sign-in hosts.
     * Refuses userinfo (`@`), non-443 ports, and IP literals.
     */
    fun isAllowed(raw: String?): Boolean {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        // Only the part before the path: java.net.URI refuses characters that web pages do use in paths and queries.
        val authorityStart = trimmed.indexOf("://").let { if (it < 0) return false else it + 3 }
        val authorityEnd = trimmed.indexOfAny(charArrayOf('/', '?', '#'), authorityStart).let { if (it < 0) trimmed.length else it }
        val uri = runCatching { URI(trimmed.substring(0, authorityEnd)) }.getOrNull() ?: return false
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
        signInPaths[host]?.let { return isSignInPath(trimmed.substring(authorityEnd), it) }
        return domainSuffixes.any { domain ->
            host == domain || host.endsWith(".$domain")
        }
    }

    /** The path is one of [allowed] or below it, also after Facebook's version part (`/v19.0/dialog/oauth`). */
    private fun isSignInPath(rest: String, allowed: List<String>): Boolean {
        val path = rest.takeWhile { it != '?' && it != '#' }.lowercase().replace(Regex("^/v[0-9.]+(?=/)"), "")
        if (path.contains("..") || path.contains("%2e") || path.contains('\\')) return false
        return allowed.any { path == it || path.startsWith("$it/") }
    }

    /**
     * Downloads may only start from an allowed page. The file itself may sit on the site's storage
     * host, which often isn't its own domain. `blob:` and `data:` keep working.
     */
    fun isDownloadAllowed(downloadUrl: String?, pageUrl: String?): Boolean {
        if (!isAllowed(pageUrl)) return false
        val trimmed = downloadUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        val scheme = trimmed.substringBefore(":", missingDelimiterValue = "").lowercase()
        if (scheme == "blob" || scheme == "data") return true
        return scheme == "https"
    }

    /** A page address that is really a model file, on a host that isn't a model site. */
    fun isModelFileLink(url: String?, pageUrl: String?): Boolean {
        val path = url.orEmpty().substringAfter("://", "").takeWhile { it != '?' && it != '#' }
        return path.contains('/') && path.substringAfterLast('.').lowercase() in modelTypes && isDownloadAllowed(url, pageUrl)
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
