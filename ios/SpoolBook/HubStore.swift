import Foundation
import Network
import dnssd
import Security

/// The pairing token lives in the keychain (not in the web view's storage), so
/// it works at whichever of the Hub's addresses the app reaches.
enum TokenStore {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "app.spoolbook.phone.hub",
        kSecAttrAccount as String: "token",
    ]

    static func read() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func save(_ token: String) {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }

    static func clear() { SecItemDelete(query as CFDictionary) }
}

/// Every address the Hub answers on (its preferred one first). When one doesn't
/// resolve or connect from the phone, the app tries the next.
enum HubAddresses {
    private static let key = "hubAddresses"

    static var all: [String] { UserDefaults.standard.stringArray(forKey: key) ?? [] }

    /// Hosts like "spoolbook.lan" or "192.168.1.10:8443", or full https URLs.
    static func add(_ items: [String], first: Bool = false) {
        let new = items.compactMap { item -> String? in
            let s = item.hasPrefix("https://") ? item : "https://\(item)"
            guard let u = URL(string: s), u.host != nil, u.host != "localhost" else { return nil }
            return "https://\(u.host!)\(u.port.map { ":\($0)" } ?? "")"
        }
        var list = first ? new + all : all + new
        var seen = Set<String>()
        list = list.filter { seen.insert($0).inserted }
        UserDefaults.standard.set(Array(list.prefix(8)), forKey: key)
    }

    static func clear() { UserDefaults.standard.removeObject(forKey: key) }

    /// The same page at the next address not tried yet.
    static func next(after failing: URL, tried: Set<String>) -> URL? {
        for base in all {
            guard let b = URL(string: base), let host = b.host, !tried.contains(base), host != failing.host || b.port != failing.port else { continue }
            var c = URLComponents(url: failing, resolvingAgainstBaseURL: false)
            c?.host = host
            c?.port = b.port
            if let u = c?.url { return u }
        }
        return nil
    }

    static func origin(of url: URL) -> String { "https://\(url.host ?? "")\(url.port.map { ":\($0)" } ?? "")" }

    /// The same path, query and fragment at another of the Hub's addresses.
    static func rebase(_ url: URL, onto base: URL) -> URL {
        var c = URLComponents(url: url, resolvingAgainstBaseURL: false)
        c?.host = base.host
        c?.port = base.port
        return c?.url ?? url
    }
}

/// iOS asks before an app may use the local network (.local names, Bonjour).
/// Browsing for the Hub's Bonjour service brings up that question early, on the
/// pairing screen, and tells us if it was turned off.
@MainActor
final class LocalNetwork: ObservableObject {
    @Published var denied = false
    private var browser: NWBrowser?

    func check() {
        guard browser == nil else { return }
        let b = NWBrowser(for: .bonjour(type: "_spoolbook._tcp", domain: nil), using: .tcp)
        b.stateUpdateHandler = { [weak self] state in
            var policyDenied = false
            if case .waiting(let e) = state, case .dns(let code) = e, code == kDNSServiceErr_PolicyDenied { policyDenied = true }
            if case .failed(let e) = state, case .dns(let code) = e, code == kDNSServiceErr_PolicyDenied { policyDenied = true }
            let ready: Bool = { if case .ready = state { return true } else { return false } }()
            Task { @MainActor in
                if policyDenied { self?.denied = true } else if ready { self?.denied = false }
            }
        }
        b.start(queue: .main)
        browser = b
    }
}

/// Tries the Hub's addresses side by side and returns the first that answers.
enum HubProbe {
    static func fastest(_ bases: [String], timeout: TimeInterval = 4) async -> String? {
        guard !bases.isEmpty else { return nil }
        return await withTaskGroup(of: String?.self) { group in
            for base in bases {
                group.addTask { await answers(base, timeout: timeout) ? base : nil }
            }
            for await result in group {
                if let result {
                    group.cancelAll()
                    return result
                }
            }
            return nil
        }
    }

    private static func answers(_ base: String, timeout: TimeInterval) async -> Bool {
        guard let url = URL(string: base + "/api/hub") else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        config.waitsForConnectivity = false
        let session = URLSession(configuration: config, delegate: TrustDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (_, response) = try await session.data(from: url)
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            netLog.notice("probe \(base, privacy: .public): \(ok ? "answered" : "bad status", privacy: .public)")
            return ok
        } catch {
            netLog.notice("probe \(base, privacy: .public): \((error as NSError).code)")
            return false
        }
    }

    /// The same certificate rule as the web view: the Hub's own CA, pinned at pairing.
    private final class TrustDelegate: NSObject, URLSessionDelegate {
        func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let trust = challenge.protectionSpace.serverTrust else { return (.performDefaultHandling, nil) }
            switch HubTrust.check(trust, host: challenge.protectionSpace.host) {
            case .trusted: return (.useCredential, URLCredential(trust: trust))
            case .system: return (.performDefaultHandling, nil)
            case .refused: return (.cancelAuthenticationChallenge, nil)
            }
        }
    }
}
