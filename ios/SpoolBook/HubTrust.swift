import CryptoKit
import Foundation
import Security

/// The Hub signs its HTTPS certificate with its own certificate authority (CA).
/// The app remembers that CA the first time it connects to a Hub, right after
/// you scan the pairing code on your own network, and from then on only trusts
/// certificates from that same CA, at any of the Hub's addresses. Nothing is installed on the
/// phone, and Safari's "Not Secure" warning doesn't apply in the app.
enum HubTrust {
    enum Verdict { case trusted, system, refused }

    private static let legacyKey = "hubCAPin"
    /// The host whose certificate changed, for the error screen.
    nonisolated(unsafe) static var lastRefused: String?
    /// Why the last check decided what it did, for the error screen and the log.
    nonisolated(unsafe) static var lastDetail: String?

    static func check(_ trust: SecTrust, host: String) -> Verdict {
        // A certificate the phone already trusts (a public one, or a CA profile you installed).
        var cfError: CFError?
        if SecTrustEvaluateWithError(trust, &cfError) { lastDetail = "trusted by the system"; return .system }
        lastDetail = "system: \(cfError.map { CFErrorCopyDescription($0) as String } ?? "untrusted")"
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let root = chain.last, chain.count >= 2 else {
            lastDetail = "the Hub didn't send its CA with its certificate"
            lastRefused = host
            return .refused
        }
        let fingerprint = SHA256.hash(data: SecCertificateCopyData(root) as Data).map { String(format: "%02x", $0) }.joined()
        let pinned = ServerStore.activePinnedCA() ?? UserDefaults.standard.string(forKey: legacyKey)
        if let pinned, pinned != fingerprint {
            lastDetail = "CA \(fingerprint.prefix(12)) isn't the paired one (\(pinned.prefix(12)))"
            lastRefused = host
            return .refused
        }
        // The CA must actually sign this certificate, for this host name.
        SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString))
        SecTrustSetAnchorCertificates(trust, [root] as CFArray)
        SecTrustSetAnchorCertificatesOnly(trust, true)
        guard SecTrustEvaluateWithError(trust, &cfError) else {
            lastDetail = "with the Hub's CA: \(cfError.map { CFErrorCopyDescription($0) as String } ?? "untrusted")"
            lastRefused = host
            return .refused
        }
        if pinned == nil {
            if ServerStore.activeServer() != nil {
                ServerStore.setActivePinnedCA(fingerprint)
            } else {
                UserDefaults.standard.set(fingerprint, forKey: legacyKey)
            }
        }
        lastRefused = nil
        lastDetail = "trusted with the Hub's CA \(fingerprint.prefix(12))"
        return .trusted
    }

    static func forgetAll() {
        ServerStore.setActivePinnedCA(nil)
        UserDefaults.standard.removeObject(forKey: legacyKey)
        lastRefused = nil
        lastDetail = nil
    }

    static let refusedPage = """
    <h2>This isn't the SpoolBook you paired with</h2>
    <p>The computer at this address has a different certificate than when you paired. That happens if SpoolBook was reinstalled or its keychain item was reset, or if something else is answering at this address.</p>
    <p>If you know why, pair again with a fresh code from the computer.</p>
    """
}
