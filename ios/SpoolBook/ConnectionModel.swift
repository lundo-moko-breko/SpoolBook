import Foundation

/// Pure connection-probing state, reason classification, backoff schedule,
/// generation-based stale-update filtering, and diagnostic formatting.
/// Mirrors android/.../phone/ConnectionModel.kt.
enum AddressProbeState: Equatable {
    case trying
    case answered(name: String?, urls: [String], paired: Bool)
    case removed
    case offline
    case localNetworkDenied
    case dnsNotFound
    case certMismatch(detail: String)
    case timedOut
    case refused
    case httpError(code: Int)
    case other(message: String)

    var isTerminal: Bool {
        if case .trying = self { return false }
        return true
    }

    var shortLabel: String {
        switch self {
        case .trying: return "Trying…"
        case .answered: return "Answered"
        case .removed: return "Phone removed"
        case .offline: return "Offline"
        case .localNetworkDenied: return "Local Network off"
        case .dnsNotFound: return "Name not found"
        case .certMismatch: return "Wrong certificate"
        case .timedOut: return "Timed out"
        case .refused: return "No answer"
        case .httpError(let code): return "Error \(code)"
        case .other: return "Couldn't connect"
        }
    }
}

struct AddressProbeResult: Identifiable, Equatable {
    var id: String { address }
    let address: String
    let state: AddressProbeState
    let detail: String?

    init(address: String, state: AddressProbeState, detail: String? = nil) {
        self.address = address
        self.state = state
        self.detail = detail
    }
}

enum ConnectionReason: Equatable {
    case offline
    case localNetworkDenied
    case dnsNotFoundWithIp
    case dnsNotFound
    case noAnswer
    case certMismatch
    case phoneRemoved
}

struct ConnectionCopy: Equatable {
    let title: String
    let message: String
    let allowAutoRetry: Bool
}

/// Guards live probe row updates against stale/cancelled searches overwriting a newer search.
final class ProbeUpdateGuard {
    private(set) var activeGeneration: Int = 0

    func beginNext() -> Int {
        activeGeneration += 1
        return activeGeneration
    }

    func cancelActive() {
        activeGeneration += 1
    }

    func shouldAccept(generation: Int, isCancelled: Bool) -> Bool {
        !isCancelled && generation == activeGeneration
    }
}

enum ConnectionModel {
    static let helpAwayFromHomeURLString = "https" + "://spoolbook.net/help/away-from-home-tailscale"
    static let actionsRevealDelaySeconds: TimeInterval = 4
    static let foregroundPingIntervalSeconds: TimeInterval = 15
    static let reconnectingMissThreshold = 2

    private static let backoffSeconds = [2, 5, 15, 30]
    private static let certMismatchRetrySeconds = 30

    /// Returns the retry wait in seconds for zero-based attempt index:
    /// - 2, 5, 15, then 30 for normal failures
    /// - 30 for `.certMismatch` (keeps retrying in case the phone returns to home Wi-Fi)
    static func retryDelaySeconds(attempt: Int, reason: ConnectionReason = .noAnswer) -> Int {
        if reason == .certMismatch { return certMismatchRetrySeconds }
        if attempt <= 0 { return backoffSeconds[0] }
        return backoffSeconds[min(attempt, backoffSeconds.count - 1)]
    }

    /// Classifies the overall failure reason from per-address probe outcomes.
    static func classify(
        results: [AddressProbeResult],
        isOffline: Bool = false,
        localNetworkDenied: Bool = false
    ) -> ConnectionReason {
        if results.contains(where: { if case .removed = $0.state { return true }; return false }) {
            return .phoneRemoved
        }

        let hasCertMismatch = results.contains {
            if case .certMismatch = $0.state { return true }
            return false
        }
        let hasUnreachable = results.contains {
            switch $0.state {
            case .timedOut, .refused, .dnsNotFound, .offline, .localNetworkDenied:
                return true
            default:
                return false
            }
        }
        // Only show the red Reset-first cert screen when every answering address was refused
        // and no other address timed out, was refused a connection, or wasn't found.
        if hasCertMismatch && !hasUnreachable {
            return .certMismatch
        }

        if isOffline || (!results.isEmpty && results.allSatisfy({ if case .offline = $0.state { return true }; return false })) {
            return .offline
        }
        if localNetworkDenied || results.contains(where: { if case .localNetworkDenied = $0.state { return true }; return false }) {
            return .localNetworkDenied
        }
        if results.contains(where: { if case .dnsNotFound = $0.state { return true }; return false }) {
            let triedIp = results.contains { isIpAddress(extractHost($0.address)) }
            return triedIp ? .dnsNotFoundWithIp : .dnsNotFound
        }
        return .noAnswer
    }

    /// When a private IP on another network answers with a different certificate while other
    /// addresses timed out or weren't found, returns a calm explanatory note for the normal screen.
    static func otherNetworkCertNote(results: [AddressProbeResult], reason: ConnectionReason) -> String? {
        if reason == .certMismatch || reason == .phoneRemoved { return nil }
        guard let certAddr = results.first(where: {
            if case .certMismatch = $0.state { return true }
            return false
        })?.address else { return nil }
        return "Another device answered at \(displayAddress(certAddr)). That's normal on a different network."
    }

    static func copy(for reason: ConnectionReason) -> ConnectionCopy {
        switch reason {
        case .offline:
            return ConnectionCopy(
                title: "You're offline",
                message: "This phone has no network connection. Turn on Wi-Fi or cellular data, then try again.",
                allowAutoRetry: true
            )
        case .localNetworkDenied:
            return ConnectionCopy(
                title: "Local Network is off",
                message: "SpoolBook isn't allowed on your local network. Turn on Local Network for SpoolBook in Settings, then try again.",
                allowAutoRetry: true
            )
        case .dnsNotFoundWithIp:
            return ConnectionCopy(
                title: "Can't reach your SpoolBook",
                message: "The Hub's name couldn't be found, and its IP address didn't answer either. Make sure this phone is on the same network as your computer.",
                allowAutoRetry: true
            )
        case .dnsNotFound:
            return ConnectionCopy(
                title: "Can't find your SpoolBook",
                message: "The Hub's name couldn't be found on this network. Make sure this phone is on the same network as your computer.",
                allowAutoRetry: true
            )
        case .noAnswer:
            return ConnectionCopy(
                title: "Can't reach your SpoolBook",
                message: "Nothing answered. Your computer may be off or asleep, or Hub sharing may be turned off in SpoolBook.",
                allowAutoRetry: true
            )
        case .certMismatch:
            return ConnectionCopy(
                title: "This isn't the SpoolBook you paired with",
                message: "The computer at this address has a different certificate than when you paired. That happens if SpoolBook was reinstalled or its keychain item was reset, or if something else is answering at this address. If you know why, reset the connection and pair again with a fresh code.",
                allowAutoRetry: true
            )
        case .phoneRemoved:
            return ConnectionCopy(
                title: "This phone was removed",
                message: "Your SpoolBook Hub answered, but this phone is no longer paired with it. Reset the connection and pair again with a fresh code from your computer.",
                allowAutoRetry: false
            )
        }
    }

    static func formatDetails(
        results: [AddressProbeResult],
        certDetail: String? = nil,
        extraLines: [String] = []
    ) -> String {
        var out: [String] = []
        for r in results {
            let line = (r.detail?.isEmpty == false ? r.detail! : r.state.shortLabel)
            out.append("\(displayAddress(r.address)): \(line)")
        }
        if let certDetail, !certDetail.isEmpty {
            out.append("Certificate check: \(certDetail)")
        }
        out.append(contentsOf: extraLines.filter { !$0.isEmpty })
        return out.joined(separator: "\n")
    }

    static func displayAddress(_ origin: String) -> String {
        var s = origin
        let httpsPrefix = "https" + "://"
        let httpPrefix = "http" + "://"
        if s.hasPrefix(httpsPrefix) { s = String(s.dropFirst(httpsPrefix.count)) }
        else if s.hasPrefix(httpPrefix) { s = String(s.dropFirst(httpPrefix.count)) }
        if s.hasSuffix("/") { s = String(s.dropLast()) }
        return s
    }

    static func extractHost(_ origin: String) -> String {
        let trimmed = origin.trimmingCharacters(in: .whitespacesAndNewlines)
        let withScheme = trimmed.contains("://") ? trimmed : ("https" + "://" + trimmed)
        guard let host = URL(string: withScheme)?.host else { return "" }
        return host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    }

    static func isIpAddress(_ host: String) -> Bool {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !h.isEmpty else { return false }
        let parts = h.split(separator: ".", omittingEmptySubsequences: false)
        if parts.count == 4, parts.allSatisfy({ p in
            !p.isEmpty && p.allSatisfy(\.isNumber) && (Int(p).map { (0...255).contains($0) } ?? false)
        }) {
            return true
        }
        if h.contains(":"), h.allSatisfy({ $0.isHexDigit || $0 == ":" || $0 == "." }) {
            return true
        }
        return false
    }
}
