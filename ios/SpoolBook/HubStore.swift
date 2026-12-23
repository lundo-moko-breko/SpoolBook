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
    func read(serverId: String) -> String?
    func save(_ token: String, serverId: String)
    func clear(serverId: String)
    func readLegacy() -> String?
    func clearLegacy()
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

    func read(serverId: String) -> String? { readAccount(account(for: serverId)) }
    func save(_ token: String, serverId: String) { saveAccount(token, account: account(for: serverId)) }
    func clear(serverId: String) { SecItemDelete(query(account: account(for: serverId)) as CFDictionary) }
    func readLegacy() -> String? { readAccount(legacyAccount) }
    func clearLegacy() { SecItemDelete(query(account: legacyAccount) as CFDictionary) }

    private func readAccount(_ account: String) -> String? {
        var q = query(account: account)
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    private func saveAccount(_ token: String, account: String) {
        let base = query(account: account)
        SecItemDelete(base as CFDictionary)
        var q = base
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }
}

enum TokenStore {
    static func read() -> String? {
        if let id = ServerStore.activeServerId {
            return KeychainTokenBackend.shared.read(serverId: id)
        }
        return KeychainTokenBackend.shared.readLegacy()
    }

    static func save(_ token: String) {
        guard let id = ServerStore.activeServerId else { return }
        KeychainTokenBackend.shared.save(token, serverId: id)
    }

    static func clear() {
        if let id = ServerStore.activeServerId {
            KeychainTokenBackend.shared.clear(serverId: id)
        }
        KeychainTokenBackend.shared.clearLegacy()
    }
}

/// Per-server storage engine with automatic, crash-safe migration from the legacy
/// single-server keys (`hubOrigin`, `hubAddresses`, `hubCAPin`, legacy keychain token).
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

    init(
        kv: KeyValueStore,
        tokens: TokenBackend,
        idGenerator: @escaping () -> String = { UUID().uuidString }
    ) {
        self.kv = kv
        self.tokens = tokens
        self.idGenerator = idGenerator
    }

    var activeServerId: String? {
        get {
            let v = kv.string(forKey: Self.keyActiveId)
            return (v?.isEmpty == false) ? v : nil
        }
        set {
            if let v = newValue, !v.isEmpty { kv.set(v, forKey: Self.keyActiveId) }
            else { kv.removeObject(forKey: Self.keyActiveId) }
        }
    }

    func servers() -> [ServerRecord] {
        guard let data = kv.data(forKey: Self.keyServers) else { return [] }
        return (try? JSONDecoder().decode([ServerRecord].self, from: data)) ?? []
    }

    private func saveServers(_ list: [ServerRecord]) {
        if let data = try? JSONEncoder().encode(list) {
            kv.set(data, forKey: Self.keyServers)
        }
    }

    func activeServer() -> ServerRecord? {
        let list = servers()
        guard !list.isEmpty else { return nil }
        if let id = activeServerId, let match = list.first(where: { $0.id == id }) {
            return match
        }
        return list.first
    }

    func upsert(_ record: ServerRecord, makeActive: Bool = false) {
        var list = servers()
        if let idx = list.firstIndex(where: { $0.id == record.id }) {
            list[idx] = record
        } else {
            list.append(record)
        }
        saveServers(list)
        if makeActive || activeServerId == nil {
            activeServerId = record.id
        }
    }

    @discardableResult
    func updateActive(_ transform: (ServerRecord) -> ServerRecord) -> ServerRecord? {
        guard let current = activeServer() else { return nil }
        let updated = transform(current)
        upsert(updated, makeActive: true)
        return updated
    }

    func removeServer(id: String) {
        tokens.clear(serverId: id)
        let remaining = servers().filter { $0.id != id }
        saveServers(remaining)
        if activeServerId == id {
            activeServerId = remaining.first?.id
        }
    }

    @discardableResult
    func beginNewServer(origin: String, alt: [String] = []) -> ServerRecord {
        let addresses = HubAddresses.merge(existing: [], items: [origin] + alt, first: true)
        let record = ServerRecord(id: idGenerator(), name: "", addresses: addresses, pinnedCA: nil, removedAddresses: [])
        upsert(record, makeActive: true)
        return record
    }

    /// Moves legacy single-server state into `ServerRecord` + per-server token storage.
    /// Safe to interrupt and re-run at any point: legacy keys are removed only after both
    /// the new server record and its per-server token are persisted.
    func migrateIfNeeded() {
        let legacyOrigin = kv.string(forKey: Self.legacyKeyOrigin)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let legacyAddresses = kv.stringArray(forKey: Self.legacyKeyAddresses) ?? []
        let legacyCA = kv.string(forKey: Self.legacyKeyCAPin)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let nonEmptyCA = (legacyCA?.isEmpty == false) ? legacyCA : nil
        let legacyToken = tokens.readLegacy()
        let nonEmptyToken = (legacyToken?.isEmpty == false) ? legacyToken : nil

        let hasLegacy = !legacyOrigin.isEmpty || !legacyAddresses.isEmpty || nonEmptyCA != nil || nonEmptyToken != nil
        guard hasLegacy else {
            kv.removeObject(forKey: Self.keyMigratingId)
            return
        }

        let existing = servers()
        if existing.isEmpty {
            let items = (legacyOrigin.isEmpty ? [] : [legacyOrigin]) + legacyAddresses
            let addresses = HubAddresses.merge(existing: [], items: items, first: true)
            if !addresses.isEmpty || nonEmptyCA != nil || nonEmptyToken != nil {
                let id: String
                if let saved = kv.string(forKey: Self.keyMigratingId), !saved.isEmpty {
                    id = saved
                } else {
                    let generated = idGenerator()
                    kv.set(generated, forKey: Self.keyMigratingId)
                    id = generated
                }
                // Step 1: Copy token under the new server id first.
                if let tok = nonEmptyToken, tokens.read(serverId: id) == nil {
                    tokens.save(tok, serverId: id)
                }
                // Step 2: Persist the server record and mark it active.
                let record = ServerRecord(id: id, name: "", addresses: addresses, pinnedCA: nonEmptyCA, removedAddresses: [])
                saveServers([record])
                activeServerId = id
            }
        } else {
            // Crash recovery: record was already persisted before legacy cleanup finished.
            let target = activeServer() ?? existing[0]
            if activeServerId == nil {
                activeServerId = target.id
            }
            if let tok = nonEmptyToken, tokens.read(serverId: target.id) == nil {
                tokens.save(tok, serverId: target.id)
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
                upsert(patched, makeActive: true)
            }
        }

        // Step 3: Clean up legacy keys only after the new record + token are safely persisted.
        kv.removeObject(forKey: Self.legacyKeyOrigin)
        kv.removeObject(forKey: Self.legacyKeyAddresses)
        kv.removeObject(forKey: Self.legacyKeyCAPin)
        tokens.clearLegacy()
        kv.removeObject(forKey: Self.keyMigratingId)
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
            await onUpdate(initial)
        }

        if isOffline {
            let offlineResults = bases.map {
                AddressProbeResult(address: $0, state: .offline, detail: "No active network")
            }
            for r in offlineResults {
                byAddress[r.address] = r
                await onUpdate(r)
            }
            return ProbeSummary(winner: nil, winnerInfo: nil, results: offlineResults)
        }

        var winner: String?
        var winnerInfo: (name: String?, urls: [String], paired: Bool)?

        await withTaskGroup(of: AddressProbeResult.self) { group in
            for base in bases {
                group.addTask {
                    await probeOne(
                        base,
                        token: isPairing ? nil : token,
                        isPairing: isPairing,
                        localNetworkDenied: localNetworkDenied,
                        timeout: timeout
                    )
                }
            }
            for await res in group {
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

    static func fastest(_ bases: [String], timeout: TimeInterval = 4) async -> String? {
        await probeAll(bases, timeout: timeout).winner
    }

    private static func probeOne(
        _ base: String,
        token: String?,
        isPairing: Bool,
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
        let delegate = TrustDelegate()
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
                if !isPairing, let token, !token.isEmpty, !paired {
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
            if delegate.refused {
                return AddressProbeResult(
                    address: base,
                    state: .certMismatch(detail: delegate.detail ?? HubTrust.lastDetail ?? "Certificate refused"),
                    detail: detail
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
            case NSURLErrorServerCertificateUntrusted, NSURLErrorSecureConnectionFailed, NSURLErrorCancelled:
                if HubTrust.lastRefused != nil {
                    state = .certMismatch(detail: HubTrust.lastDetail ?? e.localizedDescription)
                } else {
                    state = .other(message: e.localizedDescription)
                }
            default:
                state = .other(message: e.localizedDescription)
            }
            return AddressProbeResult(address: base, state: state, detail: detail)
        }
    }

    /// The same certificate rule as the web view: the Hub's own CA, pinned at pairing.
    private final class TrustDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
        var refused = false
        var detail: String?

        func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let trust = challenge.protectionSpace.serverTrust else { return (.performDefaultHandling, nil) }
            switch HubTrust.check(trust, host: challenge.protectionSpace.host) {
            case .trusted: return (.useCredential, URLCredential(trust: trust))
            case .system: return (.performDefaultHandling, nil)
            case .refused:
                refused = true
                detail = HubTrust.lastDetail
                return (.cancelAuthenticationChallenge, nil)
            }
        }
    }
}
