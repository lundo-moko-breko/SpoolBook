import Foundation
import Network
import dnssd
import Security

/// One saved SpoolBook server: its own id, name, ordered addresses, and pinned CA.
/// Its pairing token lives in the Keychain under `id`.
struct ServerRecord: Codable, Identifiable, Equatable {
    let id: String
    var name: String
    var addresses: [String]
    var pinnedCA: String?
    var removedAddresses: [String]

    init(
        id: String,
        name: String = "",
        addresses: [String] = [],
        pinnedCA: String? = nil,
        removedAddresses: [String] = []
    ) {
        self.id = id
        self.name = name
        self.addresses = addresses
        self.pinnedCA = pinnedCA
        self.removedAddresses = removedAddresses
    }
}

enum TokenReadResult: Equatable {
    case found(String)
    case notFound
    case error
}

/// Minimal key-value abstraction so migration is unit-testable without real UserDefaults.
protocol KeyValueStore: AnyObject {
    func string(forKey key: String) -> String?
    func stringArray(forKey key: String) -> [String]?
    func data(forKey key: String) -> Data?
    func set(_ value: String, forKey key: String)
    func set(_ value: Data, forKey key: String)
    func removeObject(forKey key: String)
}

final class UserDefaultsKeyValueStore: KeyValueStore {
    private let defaults: UserDefaults
    init(_ defaults: UserDefaults = .standard) { self.defaults = defaults }
    func string(forKey key: String) -> String? { defaults.string(forKey: key) }
    func stringArray(forKey key: String) -> [String]? { defaults.stringArray(forKey: key) }
    func data(forKey key: String) -> Data? { defaults.data(forKey: key) }
    func set(_ value: String, forKey key: String) { defaults.set(value, forKey: key) }
    func set(_ value: Data, forKey key: String) { defaults.set(value, forKey: key) }
    func removeObject(forKey key: String) { defaults.removeObject(forKey: key) }
}

/// Minimal token backend abstraction so migration is unit-testable without real Keychain.
protocol TokenBackend: AnyObject {
    func readResult(serverId: String) -> TokenReadResult
    @discardableResult func save(_ token: String, serverId: String) -> Bool
    func clear(serverId: String)
    func readLegacyResult() -> TokenReadResult
    func clearLegacy()
}

extension TokenBackend {
    func read(serverId: String) -> String? {
        if case .found(let tok) = readResult(serverId: serverId) { return tok }
        return nil
    }

    func readLegacy() -> String? {
        if case .found(let tok) = readLegacyResult() { return tok }
        return nil
    }
}

/// The pairing token lives in the keychain (not in the web view's storage), under
/// the server's id, so it works at whichever of the Hub's addresses the app reaches.
final class KeychainTokenBackend: TokenBackend {
    static let shared = KeychainTokenBackend()
    private let service = "app.spoolbook.phone.hub"
    private let legacyAccount = "token"

    private func query(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private func account(for serverId: String) -> String { "token.\(serverId)" }

    func readResult(serverId: String) -> TokenReadResult { readAccountResult(account(for: serverId)) }
    @discardableResult
    func save(_ token: String, serverId: String) -> Bool { saveAccount(token, account: account(for: serverId)) }
    func clear(serverId: String) { SecItemDelete(query(account: account(for: serverId)) as CFDictionary) }
    func readLegacyResult() -> TokenReadResult { readAccountResult(legacyAccount) }
    func clearLegacy() { SecItemDelete(query(account: legacyAccount) as CFDictionary) }

    private func readAccountResult(_ account: String) -> TokenReadResult {
        var q = query(account: account)
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return .notFound }
        guard status == errSecSuccess, let d = out as? Data, let str = String(data: d, encoding: .utf8) else {
            return .error
        }
        return .found(str)
    }

    private func saveAccount(_ token: String, account: String) -> Bool {
        let base = query(account: account)
        SecItemDelete(base as CFDictionary)
        var q = base
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
}

enum TokenStore {
    /// Active server's pairing token; falls back to legacy token if migration hasn't completed yet.
    static func read() -> String? {
        if let id = ServerStore.activeServerId {
            switch KeychainTokenBackend.shared.readResult(serverId: id) {
            case .found(let tok): return tok
            case .notFound, .error: return KeychainTokenBackend.shared.readLegacy()
            }
        }
        return KeychainTokenBackend.shared.readLegacy()
    }

    @discardableResult
    static func save(_ token: String) -> Bool {
        guard let id = ServerStore.activeServerId else { return false }
        return KeychainTokenBackend.shared.save(token, serverId: id)
    }

    static func clear() {
        if let id = ServerStore.activeServerId {
            KeychainTokenBackend.shared.clear(serverId: id)
        }
        KeychainTokenBackend.shared.clearLegacy()
    }
}

/// Thread-safe per-server storage engine with automatic, verified, crash-safe migration
/// from legacy single-server keys (`hubOrigin`, `hubAddresses`, `hubCAPin`, legacy keychain token).
final class ServerStoreEngine {
    static let keyServers = "servers_v1"
    static let keyActiveId = "activeServerId"
    static let keyMigratingId = "migratingServerId"

    static let legacyKeyOrigin = "hubOrigin"
    static let legacyKeyAddresses = "hubAddresses"
    static let legacyKeyCAPin = "hubCAPin"

    private let kv: KeyValueStore
    private let tokens: TokenBackend
    private let idGenerator: () -> String
    private let lock = NSRecursiveLock()

    init(
        kv: KeyValueStore,
        tokens: TokenBackend,
        idGenerator: @escaping () -> String = { UUID().uuidString }
    ) {
        self.kv = kv
        self.tokens = tokens
        self.idGenerator = idGenerator
    }

    private func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    var activeServerId: String? {
        get {
            withLock {
                let v = kv.string(forKey: Self.keyActiveId)
                return (v?.isEmpty == false) ? v : nil
            }
        }
        set {
            withLock {
                if let v = newValue, !v.isEmpty { kv.set(v, forKey: Self.keyActiveId) }
                else { kv.removeObject(forKey: Self.keyActiveId) }
            }
        }
    }

    func servers() -> [ServerRecord] {
        withLock { readServersLocked() }
    }

    private func readServersLocked() -> [ServerRecord] {
        guard let data = kv.data(forKey: Self.keyServers) else { return [] }
        return (try? JSONDecoder().decode([ServerRecord].self, from: data)) ?? []
    }

    private func saveServersLocked(_ list: [ServerRecord]) {
        if let data = try? JSONEncoder().encode(list) {
            kv.set(data, forKey: Self.keyServers)
        }
    }

    func activeServer() -> ServerRecord? {
        withLock { activeServerLocked() }
    }

    private func activeServerLocked() -> ServerRecord? {
        let list = readServersLocked()
        guard !list.isEmpty else { return nil }
        if let id = kv.string(forKey: Self.keyActiveId), !id.isEmpty,
           let match = list.first(where: { $0.id == id }) {
            return match
        }
        return list.first
    }

    func readActiveToken() -> String? {
        withLock {
            if let id = kv.string(forKey: Self.keyActiveId), !id.isEmpty {
                switch tokens.readResult(serverId: id) {
                case .found(let tok): return tok
                case .notFound, .error: return tokens.readLegacy()
                }
            }
            return tokens.readLegacy()
        }
    }

    func upsert(_ record: ServerRecord, makeActive: Bool = false) {
        withLock { upsertLocked(record, makeActive: makeActive) }
    }

    private func upsertLocked(_ record: ServerRecord, makeActive: Bool) {
        var list = readServersLocked()
        if let idx = list.firstIndex(where: { $0.id == record.id }) {
            list[idx] = record
        } else {
            list.append(record)
        }
        saveServersLocked(list)
        let currentActive = kv.string(forKey: Self.keyActiveId)
        if makeActive || currentActive == nil || currentActive!.isEmpty {
            kv.set(record.id, forKey: Self.keyActiveId)
        }
    }

    @discardableResult
    func updateActive(_ transform: (ServerRecord) -> ServerRecord) -> ServerRecord? {
        withLock {
            guard let current = activeServerLocked() else { return nil }
            let updated = transform(current)
            upsertLocked(updated, makeActive: true)
            return updated
        }
    }

    func removeServer(id: String) {
        withLock {
            tokens.clear(serverId: id)
            let remaining = readServersLocked().filter { $0.id != id }
            saveServersLocked(remaining)
            if kv.string(forKey: Self.keyActiveId) == id {
                if let next = remaining.first?.id {
                    kv.set(next, forKey: Self.keyActiveId)
                } else {
                    kv.removeObject(forKey: Self.keyActiveId)
                }
            }
        }
    }

    @discardableResult
    func beginNewServer(origin: String, alt: [String] = []) -> ServerRecord {
        withLock {
            let addresses = HubAddresses.merge(existing: [], items: [origin] + alt, first: true)
            let record = ServerRecord(id: idGenerator(), name: "", addresses: addresses, pinnedCA: nil, removedAddresses: [])
            upsertLocked(record, makeActive: true)
            return record
        }
    }

    /// Moves legacy single-server state into `ServerRecord` + per-server token storage.
    /// Safe to interrupt and re-run at any point: if reading the legacy token fails (other than
    /// not-found), or saving/verifying the new token fails, ALL legacy keys are preserved for
    /// the next start (and reads fall back to the legacy token in the meantime).
    func migrateIfNeeded() {
        withLock {
            let legacyOrigin = kv.string(forKey: Self.legacyKeyOrigin)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let legacyAddresses = kv.stringArray(forKey: Self.legacyKeyAddresses) ?? []
            let legacyCA = kv.string(forKey: Self.legacyKeyCAPin)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let nonEmptyCA = (legacyCA?.isEmpty == false) ? legacyCA : nil
            let legacyTokenResult = tokens.readLegacyResult()

            // If reading the legacy token failed (keychain unavailable), keep ALL old keys.
            if case .error = legacyTokenResult {
                return
            }
            let nonEmptyToken: String?
            if case .found(let tok) = legacyTokenResult, !tok.isEmpty {
                nonEmptyToken = tok
            } else {
                nonEmptyToken = nil
            }

            let hasLegacy = !legacyOrigin.isEmpty || !legacyAddresses.isEmpty || nonEmptyCA != nil || nonEmptyToken != nil
            guard hasLegacy else {
                kv.removeObject(forKey: Self.keyMigratingId)
                return
            }

            let existing = readServersLocked()
            if existing.isEmpty {
                let items = (legacyOrigin.isEmpty ? [] : [legacyOrigin]) + legacyAddresses
                let addresses = HubAddresses.merge(existing: [], items: items, first: true)
                guard !addresses.isEmpty || nonEmptyCA != nil || nonEmptyToken != nil else {
                    kv.removeObject(forKey: Self.keyMigratingId)
                    return
                }
                let id: String
                if let saved = kv.string(forKey: Self.keyMigratingId), !saved.isEmpty {
                    id = saved
                } else {
                    let generated = idGenerator()
                    kv.set(generated, forKey: Self.keyMigratingId)
                    id = generated
                }
                guard migrateTokenVerifiedLocked(serverId: id, legacyToken: nonEmptyToken) else {
                    // Keep all legacy keys untouched and retry next start.
                    return
                }
                let record = ServerRecord(id: id, name: "", addresses: addresses, pinnedCA: nonEmptyCA, removedAddresses: [])
                saveServersLocked([record])
                kv.set(id, forKey: Self.keyActiveId)
            } else {
                // Crash recovery: record was already persisted before legacy cleanup finished.
                let target = activeServerLocked() ?? existing[0]
                let currentActive = kv.string(forKey: Self.keyActiveId)
                if currentActive == nil || currentActive!.isEmpty {
                    kv.set(target.id, forKey: Self.keyActiveId)
                }
                guard migrateTokenVerifiedLocked(serverId: target.id, legacyToken: nonEmptyToken) else {
                    return
                }
                var patched = target
                var changed = false
                if patched.pinnedCA == nil, let ca = nonEmptyCA {
                    patched.pinnedCA = ca
                    changed = true
                }
                if patched.addresses.isEmpty, (!legacyOrigin.isEmpty || !legacyAddresses.isEmpty) {
                    let items = (legacyOrigin.isEmpty ? [] : [legacyOrigin]) + legacyAddresses
                    patched.addresses = HubAddresses.merge(existing: [], items: items, first: true)
                    changed = true
                }
                if changed {
                    upsertLocked(patched, makeActive: true)
                }
            }

            // Only delete legacy keys after both the server record and verified token are persisted.
            kv.removeObject(forKey: Self.legacyKeyOrigin)
            kv.removeObject(forKey: Self.legacyKeyAddresses)
            kv.removeObject(forKey: Self.legacyKeyCAPin)
            tokens.clearLegacy()
            kv.removeObject(forKey: Self.keyMigratingId)
        }
    }

    private func migrateTokenVerifiedLocked(serverId: String, legacyToken: String?) -> Bool {
        guard let legacyToken else { return true }
        if case .found(let existing) = tokens.readResult(serverId: serverId), existing == legacyToken {
            return true
        }
        guard tokens.save(legacyToken, serverId: serverId) else {
            return false
        }
        if case .found(let readBack) = tokens.readResult(serverId: serverId), readBack == legacyToken {
            return true
        }
        return false
    }
}

enum ServerStore {
    static let engine = ServerStoreEngine(
        kv: UserDefaultsKeyValueStore(.standard),
        tokens: KeychainTokenBackend.shared
    )

    static func migrateIfNeeded() { engine.migrateIfNeeded() }
    static var activeServerId: String? { engine.activeServerId }
    static func activeServer() -> ServerRecord? { engine.activeServer() }
    static func servers() -> [ServerRecord] { engine.servers() }
    @discardableResult
    static func beginNewServer(origin: String, alt: [String] = []) -> ServerRecord {
        engine.beginNewServer(origin: origin, alt: alt)
    }
    static func removeActiveServer() {
        guard let id = engine.activeServerId else { return }
        engine.removeServer(id: id)
    }
    static func activePinnedCA() -> String? { engine.activeServer()?.pinnedCA }
    static func setActivePinnedCA(_ fingerprint: String?) {
        engine.updateActive { var r = $0; r.pinnedCA = fingerprint; return r }
    }
    static func setActiveNameIfBlank(_ name: String?) {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return }
        engine.updateActive {
            var r = $0
            if r.name.isEmpty { r.name = trimmed }
            return r
        }
    }
}

/// Every address the active Hub answers on (its preferred one first).
enum HubAddresses {
    static var hubOrigin: String {
        get { ServerStore.activeServer()?.addresses.first ?? "" }
        set {
            if newValue.isEmpty {
                ServerStore.removeActiveServer()
                return
            }
            guard let normalized = normalizeOrigin(newValue) else { return }
            if ServerStore.activeServer() == nil {
                ServerStore.beginNewServer(origin: normalized)
            } else {
                add([normalized], first: true)
            }
        }
    }

    static var all: [String] { ServerStore.activeServer()?.addresses ?? [] }

    /// Hosts like "spoolbook.lan" or "192.168.1.10:8443", or full https URLs.
    static func add(_ items: [String], first: Bool = false) {
        guard let current = ServerStore.activeServer() else { return }
        let merged = merge(existing: current.addresses, items: items, first: first)
        ServerStore.engine.updateActive { var r = $0; r.addresses = merged; return r }
    }

    static func clear() { ServerStore.removeActiveServer() }

    static func merge(existing: [String], items: [String], first: Bool) -> [String] {
        let new = items.compactMap { normalizeOrigin($0) }
        let combined = first ? (new + existing) : (existing + new)
        var seen = Set<String>()
        return Array(combined.filter { seen.insert($0).inserted }.prefix(8))
    }

    static func normalizeOrigin(_ item: String) -> String? {
        let trimmed = item.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let httpsPrefix = "https" + "://"
        let s = trimmed.lowercased().hasPrefix(httpsPrefix) ? trimmed : (httpsPrefix + trimmed)
        guard let u = URL(string: s), u.scheme?.lowercased() == "https",
              let host = u.host?.lowercased(), !host.isEmpty, host != "localhost" else { return nil }
        let port = (u.port.map { $0 != 443 ? ":\($0)" : "" }) ?? ""
        return "\(httpsPrefix)\(host)\(port)"
    }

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

    static func origin(of url: URL) -> String {
        let httpsPrefix = "https" + "://"
        let host = url.host?.lowercased() ?? ""
        let port = (url.port.map { $0 != 443 ? ":\($0)" : "" }) ?? ""
        return "\(httpsPrefix)\(host)\(port)"
    }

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

struct ProbeSummary {
    let winner: String?
    let winnerInfo: (name: String?, urls: [String], paired: Bool)?
    let results: [AddressProbeResult]
}

/// Probes the Hub's addresses side by side, reporting live per-address status.
/// Security: sends the Bearer token ONLY when a pinned CA exists and `requirePinnedCA`
/// is enforced by `HubTrust.check` (even if the system trusts the cert).
enum HubProbe {
    static func probeAll(
        _ bases: [String],
        token: String? = nil,
        isPairing: Bool = false,
        isOffline: Bool = false,
        localNetworkDenied: Bool = false,
        timeout: TimeInterval = 4,
        onUpdate: @MainActor @escaping (AddressProbeResult) -> Void = { _ in }
    ) async -> ProbeSummary {
        guard !bases.isEmpty else { return ProbeSummary(winner: nil, winnerInfo: nil, results: []) }
        var byAddress: [String: AddressProbeResult] = [:]
        for base in bases {
            let initial = AddressProbeResult(address: base, state: .trying)
            byAddress[base] = initial
            if !Task.isCancelled { await onUpdate(initial) }
        }

        if isOffline {
            let offlineResults = bases.map {
                AddressProbeResult(address: $0, state: .offline, detail: "No active network")
            }
            for r in offlineResults {
                byAddress[r.address] = r
                if !Task.isCancelled { await onUpdate(r) }
            }
            return ProbeSummary(winner: nil, winnerInfo: nil, results: offlineResults)
        }

        let sendToken = !isPairing && !(token ?? "").isEmpty && HubTrust.hasPinnedCA()
        var winner: String?
        var winnerInfo: (name: String?, urls: [String], paired: Bool)?

        await withTaskGroup(of: AddressProbeResult.self) { group in
            for base in bases {
                group.addTask {
                    await probeOne(
                        base,
                        token: sendToken ? token : nil,
                        isPairing: isPairing,
                        requirePinnedCA: sendToken,
                        localNetworkDenied: localNetworkDenied,
                        timeout: timeout
                    )
                }
            }
            for await res in group {
                if Task.isCancelled { break }
                byAddress[res.address] = res
                await onUpdate(res)
                if case .answered(let name, let urls, let paired) = res.state {
                    winner = res.address
                    winnerInfo = (name: name, urls: urls, paired: paired)
                    group.cancelAll()
                    break
                }
            }
        }

        return ProbeSummary(
            winner: winner,
            winnerInfo: winnerInfo,
            results: bases.compactMap { byAddress[$0] }
        )
    }

    /// Quiet single-address check used while a page is open in the foreground.
    static func ping(_ base: String, timeout: TimeInterval = 4) async -> Bool {
        let res = await probeOne(
            base,
            token: nil,
            isPairing: false,
            requirePinnedCA: false,
            localNetworkDenied: false,
            timeout: timeout
        )
        if case .answered = res.state { return true }
        return false
    }

    static func fastest(_ bases: [String], timeout: TimeInterval = 4) async -> String? {
        await probeAll(bases, timeout: timeout).winner
    }

    private static func probeOne(
        _ base: String,
        token: String?,
        isPairing: Bool,
        requirePinnedCA: Bool,
        localNetworkDenied: Bool,
        timeout: TimeInterval
    ) async -> AddressProbeResult {
        guard let url = URL(string: base + "/api/hub") else {
            return AddressProbeResult(address: base, state: .other(message: "Invalid address"), detail: "Invalid URL: \(base)")
        }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        config.waitsForConnectivity = false
        let delegate = TrustDelegate(requirePinnedCA: requirePinnedCA)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var req = URLRequest(url: url)
        if let token, !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        do {
            let (data, response) = try await session.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 200 {
                let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                let name = (json?["name"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                let paired = (json?["paired"] as? Bool) ?? true
                let urls = (json?["urls"] as? [String]) ?? []
                netLog.notice("probe \(base, privacy: .public): answered (paired=\(paired))")
                // Only honor phoneRemoved from an address verified against the pinned CA.
                if !isPairing, requirePinnedCA, delegate.snapshot().matchedPinnedCA, let token, !token.isEmpty, !paired {
                    return AddressProbeResult(
                        address: base,
                        state: .removed,
                        detail: "HTTP 200 /api/hub · paired=false (this phone was removed)"
                    )
                }
                return AddressProbeResult(
                    address: base,
                    state: .answered(name: name, urls: urls, paired: paired),
                    detail: "HTTP 200 OK"
                )
            } else {
                netLog.notice("probe \(base, privacy: .public): status \(status)")
                return AddressProbeResult(address: base, state: .httpError(code: status), detail: "HTTP \(status)")
            }
        } catch {
            let e = error as NSError
            let detail = "\(e.domain) \(e.code): \(e.localizedDescription)"
            netLog.notice("probe \(base, privacy: .public): \(e.code)")
            let tls = delegate.snapshot()
            if tls.refused {
                return AddressProbeResult(
                    address: base,
                    state: .certMismatch(detail: tls.detail ?? "Certificate refused"),
                    detail: tls.detail.map { "\(detail)\nCertificate check: \($0)" } ?? detail
                )
            }
            let state: AddressProbeState
            switch e.code {
            case NSURLErrorNotConnectedToInternet, NSURLErrorDataNotAllowed:
                state = .offline
            case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
                state = localNetworkDenied ? .localNetworkDenied : .dnsNotFound
            case NSURLErrorTimedOut:
                state = .timedOut
            case NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost:
                state = localNetworkDenied ? .localNetworkDenied : .refused
            default:
                state = .other(message: e.localizedDescription)
            }
            return AddressProbeResult(address: base, state: state, detail: detail)
        }
    }

    /// Per-request TLS delegate so certificate verdicts never bleed across parallel probes.
    private final class TrustDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
        private let requirePinnedCA: Bool
        private let lock = NSLock()
        private var refused = false
        private var detail: String?
        private var matchedPinnedCA = false

        init(requirePinnedCA: Bool) {
            self.requirePinnedCA = requirePinnedCA
        }

        func snapshot() -> (refused: Bool, detail: String?, matchedPinnedCA: Bool) {
            lock.lock()
            defer { lock.unlock() }
            return (refused, detail, matchedPinnedCA)
        }

        private func record(_ result: HubTrust.CheckResult) {
            lock.lock()
            detail = result.detail
            matchedPinnedCA = result.matchedPinnedCA
            if result.verdict == .refused { refused = true }
            lock.unlock()
        }

        func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let trust = challenge.protectionSpace.serverTrust else { return (.performDefaultHandling, nil) }
            let result = HubTrust.check(trust, host: challenge.protectionSpace.host, requirePinnedCA: requirePinnedCA)
            record(result)
            switch result.verdict {
            case .trusted: return (.useCredential, URLCredential(trust: trust))
            case .system: return (.performDefaultHandling, nil)
            case .refused: return (.cancelAuthenticationChallenge, nil)
            }
        }
    }
}
