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

    var addressesStatusLabel: String {
        switch self {
        case .trying: return "Checking…"
        case .answered: return "Answers now"
        default: return shortLabel
        }
    }
}

enum AddressKind: String, Equatable {
    case name = "Name"
    case homeNetwork = "Home network"
    case tailscale = "Tailscale"
}

enum AddressValidationError: LocalizedError, Equatable {
    case empty
    case whitespace
    case nonHttpsScheme
    case userinfo
    case pathOrQuery
    case wildcard
    case loopbackOrUnspecified
    case invalidHost
    case invalidPort
    case listFull

    var errorDescription: String? {
        switch self {
        case .empty: return "Enter a host name or IP address."
        case .whitespace: return "Addresses can't contain spaces."
        case .nonHttpsScheme: return "Only https addresses are allowed."
        case .userinfo: return "Addresses can't include a username or password."
        case .pathOrQuery: return "Enter only the host name (and optional port), without a path or query."
        case .wildcard: return "Wildcard addresses aren't allowed."
        case .loopbackOrUnspecified: return "Localhost and loopback addresses aren't allowed."
        case .invalidHost: return "Enter a valid host name or IP address."
        case .invalidPort: return "Port must be between 1 and 65535."
        case .listFull: return "The list is full. Remove an address first."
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
    static let privacyPolicyURLString = "https" + "://spoolbook.net/privacy/"
    static let actionsRevealDelaySeconds: TimeInterval = 4
    static let foregroundPingIntervalSeconds: TimeInterval = 15
    static let reconnectingMissThreshold = 2
    static let primaryHeadStartSeconds: TimeInterval = 0.7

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

    static func parseIpv4Octets(_ host: String) -> [Int]? {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let parts = h.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var octets: [Int] = []
        for p in parts {
            guard !p.isEmpty, p.allSatisfy(\.isNumber), let n = Int(p), (0...255).contains(n) else { return nil }
            octets.append(n)
        }
        return octets
    }

    static func isIpAddress(_ host: String) -> Bool {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !h.isEmpty else { return false }
        if parseIpv4Octets(h) != nil { return true }
        if h.contains(":"), h.allSatisfy({ $0.isHexDigit || $0 == ":" || $0 == "." }) {
            return true
        }
        return false
    }

    static func isTailscaleHost(_ host: String) -> Bool {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            .lowercased()
        if h.hasSuffix(".ts.net") { return true }
        if let octets = parseIpv4Octets(h) {
            return octets[0] == 100 && (64...127).contains(octets[1])
        }
        if h.hasPrefix("fd7a:115c:a1e0:") { return true }
        return false
    }

    static func classifyAddressKind(_ origin: String) -> AddressKind {
        let host = extractHost(origin).lowercased()
        if isTailscaleHost(host) { return .tailscale }
        if isIpAddress(host) { return .homeNetwork }
        return .name
    }

    static func isLoopbackOrUnspecifiedHost(_ host: String) -> Bool {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            .lowercased()
        if h == "localhost" || h.hasSuffix(".localhost") { return true }
        if let octets = parseIpv4Octets(h) {
            if octets[0] == 127 { return true }
            if octets == [0, 0, 0, 0] { return true }
            return false
        }
        if h == "::1" || h == "0:0:0:0:0:0:0:1" || h == "::" || h == "0:0:0:0:0:0:0:0" {
            return true
        }
        return false
    }

    /// Strictly validates a user-entered Hub address and normalizes it to `https://<host>` or
    /// `https://<host>:<port>` (omitting `:443`). Refuses non-https schemes, userinfo, paths,
    /// queries, fragments, whitespace/control chars, wildcards, localhost, loopback, and unspecified.
    static func validateUserAddress(_ raw: String) -> Result<String, AddressValidationError> {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .failure(.empty) }
        if trimmed.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0) }) {
            return .failure(.whitespace)
        }
        let httpsPrefix = "https" + "://"
        let lower = trimmed.lowercased()
        if lower.contains("://") {
            guard lower.hasPrefix(httpsPrefix) else { return .failure(.nonHttpsScheme) }
        }
        let candidate = lower.hasPrefix(httpsPrefix) ? trimmed : (httpsPrefix + trimmed)
        if candidate.contains("@") { return .failure(.userinfo) }
        if candidate.contains("?") || candidate.contains("#") { return .failure(.pathOrQuery) }
        if candidate.contains("*") { return .failure(.wildcard) }

        guard let components = URLComponents(string: candidate), components.scheme?.lowercased() == "https" else {
            return .failure(.invalidHost)
        }
        if components.user != nil || components.password != nil { return .failure(.userinfo) }
        if !components.path.isEmpty && components.path != "/" { return .failure(.pathOrQuery) }
        if components.query != nil || components.fragment != nil { return .failure(.pathOrQuery) }

        guard let rawHost = components.host?.lowercased(), !rawHost.isEmpty else {
            return .failure(.invalidHost)
        }
        let unbracketed = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !unbracketed.isEmpty else { return .failure(.invalidHost) }
        if isLoopbackOrUnspecifiedHost(unbracketed) { return .failure(.loopbackOrUnspecified) }

        if !isIpAddress(unbracketed) {
            let labels = unbracketed.split(separator: ".", omittingEmptySubsequences: false)
            let valid = labels.allSatisfy { label in
                !label.isEmpty && label.count <= 63 &&
                !label.hasPrefix("-") && !label.hasSuffix("-") &&
                label.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
            }
            if !valid { return .failure(.invalidHost) }
        }

        if let port = components.port, !(1...65535).contains(port) {
            return .failure(.invalidPort)
        }
        let formattedHost = unbracketed.contains(":") ? "[\(unbracketed)]" : unbracketed
        let portSuffix: String
        if let port = components.port, port != 443 {
            portSuffix = ":\(port)"
        } else {
            portSuffix = ""
        }
        return .success("\(httpsPrefix)\(formattedHost)\(portSuffix)")
    }
}
