import CryptoKit
import Foundation
import Security

/// The Hub signs its HTTPS certificate with its own certificate authority (CA).
/// The app pins that CA only once during an explicit pairing flow (`beginPairing()`),
/// and from then on only trusts certificates from that same CA at any of the Hub's
/// addresses. Per-request check results are returned directly (no shared `lastRefused`
/// state), and legacy `hubCAPin` is never read or written here after migration.
enum HubTrust {
    enum Verdict { case trusted, system, refused }

    struct CheckResult {
        let verdict: Verdict
        let detail: String
        let matchedPinnedCA: Bool
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var allowFirstContactPin = false

    /// Armed only during an explicit pairing flow so the Hub's CA can be pinned once.
    static func beginPairing() {
        lock.lock()
        allowFirstContactPin = true
        lock.unlock()
    }

    static func hasPinnedCA() -> Bool {
        let ca = ServerStore.activePinnedCA()
        return ca != nil && !ca!.isEmpty
    }

    private static func mayPin() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return allowFirstContactPin
    }

    /// Pins the CA of the first address that passed every check; false if another CA got there first.
    private static func pinOnce(_ fingerprint: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard ServerStore.pinActiveIfAbsent(fingerprint) else { return false }
        allowFirstContactPin = false
        return true
    }

    /// Evaluates `trust` for `host`, returning a per-request `CheckResult`.
    /// When `requirePinnedCA` is true (used whenever a probe sends the Bearer token),
    /// the chain MUST end in the stored pinned CA even if the OS system trusts the cert.
    static func check(_ trust: SecTrust, host: String, requirePinnedCA: Bool = false) -> CheckResult {
        let pinned = ServerStore.activePinnedCA()

        if requirePinnedCA {
            guard let pinned, !pinned.isEmpty else {
                return CheckResult(
                    verdict: .refused,
                    detail: "no pinned Hub CA stored",
                    matchedPinnedCA: false
                )
            }
            return verifyAgainstHubCA(trust, host: host, expectedPin: pinned, canPin: false)
        }

        // A certificate the phone already trusts (a public one, or a CA profile you installed).
        var cfError: CFError?
        if SecTrustEvaluateWithError(trust, &cfError) {
            return CheckResult(verdict: .system, detail: "trusted by the system", matchedPinnedCA: false)
        }

        return verifyAgainstHubCA(trust, host: host, expectedPin: pinned, canPin: pinned == nil)
    }

    private static func verifyAgainstHubCA(
        _ trust: SecTrust,
        host: String,
        expectedPin: String?,
        canPin: Bool
    ) -> CheckResult {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let root = chain.last,
              chain.count >= 2 else {
            return CheckResult(
                verdict: .refused,
                detail: "the Hub didn't send its CA with its certificate",
                matchedPinnedCA: false
            )
        }

        let fingerprint = SHA256.hash(data: SecCertificateCopyData(root) as Data)
            .map { String(format: "%02x", $0) }
            .joined()

        if let expectedPin, !expectedPin.isEmpty {
            if expectedPin != fingerprint {
                return CheckResult(
                    verdict: .refused,
                    detail: "CA \(fingerprint.prefix(12)) isn't the paired one (\(expectedPin.prefix(12)))",
                    matchedPinnedCA: false
                )
            }
        } else {
            // No pin stored: refuse unless we are explicitly in a first-contact pairing flow.
            guard canPin, mayPin() else {
                return CheckResult(
                    verdict: .refused,
                    detail: "no paired Hub CA stored; pair again to trust a new Hub",
                    matchedPinnedCA: false
                )
            }
        }

        // The CA must actually sign this certificate, for this host name.
        var cfError: CFError?
        SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString))
        SecTrustSetAnchorCertificates(trust, [root] as CFArray)
        SecTrustSetAnchorCertificatesOnly(trust, true)
        guard SecTrustEvaluateWithError(trust, &cfError) else {
            let errText = cfError.map { CFErrorCopyDescription($0) as String } ?? "untrusted"
            return CheckResult(
                verdict: .refused,
                detail: "with the Hub's CA: \(errText)",
                matchedPinnedCA: false
            )
        }

        if (expectedPin ?? "").isEmpty, !pinOnce(fingerprint) {
            return CheckResult(
                verdict: .refused,
                detail: "another address of this Hub answered with a different CA",
                matchedPinnedCA: false
            )
        }
        return CheckResult(
            verdict: .trusted,
            detail: "trusted with the Hub's CA \(fingerprint.prefix(12))",
            matchedPinnedCA: true
        )
    }

    static func forgetAll() {
        lock.lock()
        allowFirstContactPin = false
        lock.unlock()
        ServerStore.setActivePinnedCA(nil)
    }
}
