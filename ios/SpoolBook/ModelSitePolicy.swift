import Foundation

/// Pure allow-list policy for the in-app model-site sheet (`SiteSheet`).
///
/// Kept in lockstep with `android/app/src/main/java/app/spoolbook/phone/ModelSitePolicy.kt`
/// and `app/src/modelSitePolicy.ts`. Nothing the web page sends can widen this list.
enum ModelSitePolicy {
    /// Domains allowed as exact host or any subdomain (`host == d || host.hasSuffix("." + d)`).
    static let domainSuffixes: Set<String> = [
        "makerworld.com",
        "bambulab.com",
        "printables.com",
        "thingiverse.com",
        "thangs.com",
        "cults3d.com",
        "myminifactory.com",
    ]

    /// Hosts allowed as exact match only (download CDNs and shared sign-in hosts).
    static let exactHosts: Set<String> = [
        "makerworld.bblmw.com",
        "public-cdn.bblmw.com",
        "account.prusa3d.com",
        "accounts.google.com",
        "appleid.apple.com",
    ]

    private static let facebookPaths = ["/login", "/login.php", "/dialog", "/checkpoint", "/privacy/consent", "/two_step_verification", "/recover", "/oidc", "/oauth", "/unified/login_via"]

    /// Shared sign-in providers: only their sign-in pages, or the whole of Facebook and GitHub would open in the app.
    static let signInPaths: [String: [String]] = [
        "www.facebook.com": facebookPaths,
        "m.facebook.com": facebookPaths,
        "github.com": ["/login", "/session", "/sessions", "/password_reset"],
    ]

    /// Files the Vault takes.
    static let modelTypes: Set<String> = ["3mf", "stl", "obj", "step", "stp", "zip"]

    static let blockedMessage = "SpoolBook only opens model sites here."

    /// Returns true only for HTTPS URLs on allowed model-site, download, or sign-in hosts.
    /// Refuses userinfo (`@`), non-443 ports, and IP literals.
    static func isAllowed(_ url: URL?) -> Bool {
        guard let url else { return false }
        return isAllowed(url.absoluteString)
    }

    static func isAllowed(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        guard let components = URLComponents(string: trimmed) else { return false }
        guard components.scheme?.lowercased() == "https" else { return false }
        // Refuse any userinfo (e.g. username or password before "@").
        if components.user != nil || components.password != nil { return false }
        if hasRawUserInfo(trimmed) { return false }
        // Refuse odd ports (only default/unset or 443).
        if let port = components.port, port != 443 { return false }
        guard var host = components.host?.lowercased(), !host.isEmpty else { return false }
        if host.hasSuffix(".") {
            host.removeLast()
        }
        guard !host.isEmpty else { return false }
        if isIPAddressLiteral(host) { return false }
        if exactHosts.contains(host) { return true }
        if let allowed = signInPaths[host] { return isSignInPath(components.percentEncodedPath, allowed) }
        return domainSuffixes.contains { domain in
            host == domain || host.hasSuffix("." + domain)
        }
    }

    /// The path is one of `allowed` or below it, also after Facebook's version part (`/v19.0/dialog/oauth`).
    private static func isSignInPath(_ rawPath: String, _ allowed: [String]) -> Bool {
        let path = rawPath.lowercased().replacingOccurrences(of: "^/v[0-9.]+(?=/)", with: "", options: .regularExpression)
        if path.contains("..") || path.contains("%2e") || path.contains("\\") || path.contains("%5c") { return false }
        return allowed.contains { path == $0 || path.hasPrefix($0 + "/") }
    }

    /// Downloads may only start from an allowed page. The file itself may sit on the site's storage
    /// host, which often isn't its own domain. `blob:` and `data:` keep working.
    static func isDownloadAllowed(downloadURL: URL?, fromPage pageURL: URL?) -> Bool {
        guard isAllowed(pageURL) else { return false }
        guard let downloadURL else { return true }
        let scheme = downloadURL.scheme?.lowercased() ?? ""
        if scheme == "blob" || scheme == "data" { return true }
        return scheme == "https"
    }

    /// A page address that is really a model file, on a host that isn't a model site.
    static func isModelFileLink(_ url: URL?, fromPage pageURL: URL?) -> Bool {
        guard let url else { return false }
        return modelTypes.contains(url.pathExtension.lowercased()) && isDownloadAllowed(downloadURL: url, fromPage: pageURL)
    }

    /// Extra guard for empty userinfo where URLComponents.user may be nil or empty.
    private static func hasRawUserInfo(_ raw: String) -> Bool {
        guard let schemeEnd = raw.range(of: "://")?.upperBound else { return false }
        let rest = raw[schemeEnd...]
        let authorityEnd = rest.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? rest.endIndex
        return rest[..<authorityEnd].contains("@")
    }

    static func isIPAddressLiteral(_ host: String) -> Bool {
        if host.contains(":") || host.contains("[") || host.contains("]") {
            return true
        }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        return parts.allSatisfy { part in
            guard !part.isEmpty, part.count <= 3, part.allSatisfy({ $0.isASCII && $0.isNumber }) else {
                return false
            }
            if let value = Int(part) {
                return (0...255).contains(value)
            }
            return false
        }
    }
}
