import CryptoKit
import Foundation
import Security

/// The Hub signs its HTTPS certificate with its own certificate authority (CA).
/// The app pins that CA only once during an explicit pairing flow (`beginPairing()`),
/// and from then on only trusts certificates from that same CA at any of the Hub's
/// addresses — even if the OS system trusts a different certificate.
/// Pairing links may carry `&ca=<hex prefix>` (first 16 bytes of CA DER SHA-256);
/// when present, first contact must match that prefix or be refused without pinning.
enum HubTrust {
    enum Verdict { case trusted, system, refused }

    struct CheckResult {
        let verdict: Verdict
        let detail: String
        let matchedPinnedCA: Bool
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var allowFirstContactPin = false
    nonisolated(unsafe) private static var expectedPairingCAPrefix: String?
    nonisolated(unsafe) private static var pairingServerId: String?

    /// Armed only during an explicit pairing flow so the Hub's CA can be pinned once
    /// onto `serverId` (or the active server when omitted).
    static func beginPairing(expectedCAPrefix: String? = nil, serverId: String? = nil) {
        let normalized = expectedCAPrefix?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        lock.lock()
        allowFirstContactPin = true
        expectedPairingCAPrefix = (normalized?.isEmpty == false) ? normalized : nil
        pairingServerId = serverId ?? ServerStore.activeServerId
        lock.unlock()
    }

    static func hasPinnedCA(serverId: String? = nil) -> Bool {
        let ca: String?
        if let serverId {
            ca = ServerStore.server(id: serverId)?.pinnedCA
        } else {
            ca = ServerStore.activePinnedCA()
        }
        return ca != nil && !ca!.isEmpty
    }

    private static func pairingState(for serverId: String?) -> (mayPin: Bool, expectedPrefix: String?) {
        lock.lock()
        defer { lock.unlock() }
        // Only allow first-contact pinning for the exact server that initiated pairing.
        if let target = serverId, let armed = pairingServerId, target != armed {
            return (false, nil)
        }
        return (allowFirstContactPin, expectedPairingCAPrefix)
    }

    /// Pure helper for checking a CA SHA-256 hex fingerprint against a pairing link's `&ca=` prefix.
    static func matchesCAPrefix(fingerprint: String, expectedPrefix: String?) -> Bool {
        guard let prefix = expectedPrefix?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !prefix.isEmpty else {
            return true
        }
        return fingerprint.lowercased().hasPrefix(prefix)
    }

    /// Pins the CA of the first address that passed every check; false if another CA got there first.
    private static func pinOnce(_ fingerprint: String, serverId: String?) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let ok: Bool
        if let target = serverId {
            ok = ServerStore.pinServerIfAbsent(id: target, fingerprint: fingerprint)
            if ok {
                _ = ServerStore.mergeDuplicateByCA(serverId: target, fingerprint: fingerprint)
            }
        } else {
            ok = ServerStore.pinActiveIfAbsent(fingerprint)
            if ok, let activeId = ServerStore.activeServerId {
                _ = ServerStore.mergeDuplicateByCA(serverId: activeId, fingerprint: fingerprint)
            }
        }
        guard ok else { return false }
        if serverId == nil || pairingServerId == serverId {
            allowFirstContactPin = false
            expectedPairingCAPrefix = nil
            pairingServerId = nil
        }
        return true
    }

    /// Evaluates `trust` for `host`, returning a per-request `CheckResult`.
    /// Once a CA is pinned (or when `requirePinnedCA` is true, or when `&ca=` is armed
    /// during pairing), the chain MUST end in the expected/pinned CA even if the OS
    /// system trusts the certificate.
    static func check(
        _ trust: SecTrust,
        host: String,
        requirePinnedCA: Bool = false,
        serverId: String? = nil,
        pinnedOverride: String? = nil
    ) -> CheckResult {
        let pinned = pinnedOverride ?? (serverId.flatMap { ServerStore.server(id: $0)?.pinnedCA } ?? (serverId == nil ? ServerStore.activePinnedCA() : nil))
        let hasPin = (pinned?.isEmpty == false)
        let pairing = pairingState(for: serverId)

        if requirePinnedCA || hasPin {
            guard let pinned, !pinned.isEmpty else {
                return CheckResult(
                    verdict: .refused,
                    detail: "no pinned Hub CA stored",
                    matchedPinnedCA: false
                )
            }
            return verifyAgainstHubCA(
                trust,
                host: host,
                expectedPin: pinned,
                canPin: false,
                expectedPrefix: nil,
                serverId: serverId
            )
        }

        // If a pairing link specified `&ca=`, never allow system trust to bypass it.
        if pairing.expectedPrefix != nil {
            return verifyAgainstHubCA(
                trust,
                host: host,
                expectedPin: nil,
                canPin: pairing.mayPin,
                expectedPrefix: pairing.expectedPrefix,
                serverId: serverId
            )
        }

        // Unpinned without `&ca=`: allow a certificate the phone already trusts (e.g. a reverse proxy
        // during initial pairing) or fall through to Hub CA pinning if pairing is armed.
        var cfError: CFError?
        if SecTrustEvaluateWithError(trust, &cfError) {
            return CheckResult(verdict: .system, detail: "trusted by the system", matchedPinnedCA: false)
        }

        return verifyAgainstHubCA(
            trust,
            host: host,
            expectedPin: nil,
            canPin: pairing.mayPin,
            expectedPrefix: nil,
            serverId: serverId
        )
    }

    private static func verifyAgainstHubCA(
        _ trust: SecTrust,
        host: String,
        expectedPin: String?,
        canPin: Bool,
        expectedPrefix: String?,
        serverId: String?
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
            guard canPin else {
                return CheckResult(
                    verdict: .refused,
                    detail: "no paired Hub CA stored; pair again to trust a new Hub",
                    matchedPinnedCA: false
                )
            }
            if let expectedPrefix, !matchesCAPrefix(fingerprint: fingerprint, expectedPrefix: expectedPrefix) {
                return CheckResult(
                    verdict: .refused,
                    detail: "CA \(fingerprint.prefix(12)) doesn't match the pairing link (\(expectedPrefix.prefix(12)))",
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

        if (expectedPin ?? "").isEmpty, !pinOnce(fingerprint, serverId: serverId) {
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

    static func forget(serverId: String) {
        lock.lock()
        if pairingServerId == serverId {
            allowFirstContactPin = false
            expectedPairingCAPrefix = nil
            pairingServerId = nil
        }
        lock.unlock()
        ServerStore.setPinnedCA(serverId: serverId, fingerprint: nil)
    }

    static func forgetAll() {
        lock.lock()
        allowFirstContactPin = false
        expectedPairingCAPrefix = nil
        pairingServerId = nil
        lock.unlock()
        ServerStore.setActivePinnedCA(nil)
    }
}
