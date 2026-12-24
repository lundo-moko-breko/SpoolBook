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
    /// Active server's pairing token; falls back to legacy token only for the migrating server.
    static func read() -> String? {
        guard let id = ServerStore.activeServerId else { return nil }
        return read(serverId: id)
    }

    static func read(serverId: String) -> String? {
        switch KeychainTokenBackend.shared.readResult(serverId: serverId) {
        case .found(let tok): return tok
        case .notFound, .error:
            return ServerStore.migratingServerId == serverId ? KeychainTokenBackend.shared.readLegacy() : nil
        }
    }

    @discardableResult
    static func save(_ token: String) -> Bool {
        guard let id = ServerStore.activeServerId else { return false }
        return KeychainTokenBackend.shared.save(token, serverId: id)
    }

    @discardableResult
    static func save(_ token: String, serverId: String) -> Bool {
        KeychainTokenBackend.shared.save(token, serverId: serverId)
    }

    static func clear() {
        if let id = ServerStore.activeServerId {
            KeychainTokenBackend.shared.clear(serverId: id)
        }
        KeychainTokenBackend.shared.clearLegacy()
    }

    static func clear(serverId: String) {
        KeychainTokenBackend.shared.clear(serverId: serverId)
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

    var migratingServerId: String? {
        withLock {
            let v = kv.string(forKey: Self.keyMigratingId)
            return (v?.isEmpty == false) ? v : nil
        }
    }

    func readActiveToken() -> String? {
        withLock {
            guard let id = kv.string(forKey: Self.keyActiveId), !id.isEmpty else { return nil }
            switch tokens.readResult(serverId: id) {
            case .found(let tok): return tok
            case .notFound, .error:
                let migrating = kv.string(forKey: Self.keyMigratingId)
                return (migrating?.isEmpty == false && migrating == id) ? tokens.readLegacy() : nil
            }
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

    func server(id: String) -> ServerRecord? {
        withLock { readServersLocked().first { $0.id == id } }
    }

    func readToken(serverId: String) -> String? {
        withLock {
            switch tokens.readResult(serverId: serverId) {
            case .found(let tok): return tok
            case .notFound, .error:
                let migrating = kv.string(forKey: Self.keyMigratingId)
                if migrating?.isEmpty == false, migrating == serverId {
                    return tokens.readLegacy()
                }
                return nil
            }
        }
    }

    @discardableResult
    func saveToken(_ token: String, serverId: String) -> Bool {
        withLock {
            guard readServersLocked().contains(where: { $0.id == serverId }) else { return false }
            return tokens.save(token, serverId: serverId)
        }
    }

    @discardableResult
    func switchServer(id: String) -> ServerRecord? {
        withLock {
            let list = readServersLocked()
            guard let target = list.first(where: { $0.id == id }) else { return nil }
            kv.set(target.id, forKey: Self.keyActiveId)
            return target
        }
    }

    @discardableResult
    func renameServer(id: String, name: String) -> ServerRecord? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return updateServer(id: id) { var r = $0; r.name = trimmed; return r }
    }

    @discardableResult
    func updateServer(id: String, _ transform: (ServerRecord) -> ServerRecord) -> ServerRecord? {
        withLock {
            var list = readServersLocked()
            guard let idx = list.firstIndex(where: { $0.id == id }) else { return nil }
            let updated = transform(list[idx])
            list[idx] = updated
            saveServersLocked(list)
            return updated
        }
    }

    func removeServer(id: String) {
        withLock {
            tokens.clear(serverId: id)
            // Reset before the migration finished: the old keys must not bring this Hub back.
            if kv.string(forKey: Self.keyMigratingId) == id { clearLegacyLocked() }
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

            let nonEmptyToken: String?
            if case .found(let tok) = legacyTokenResult, !tok.isEmpty { nonEmptyToken = tok } else { nonEmptyToken = nil }

            let items = (legacyOrigin.isEmpty ? [] : [legacyOrigin]) + legacyAddresses
            let existing = readServersLocked()
            var migratingId = kv.string(forKey: Self.keyMigratingId) ?? ""
            if existing.isEmpty {
                let addresses = HubAddresses.merge(existing: [], items: items, first: true)
                guard !addresses.isEmpty || nonEmptyCA != nil || nonEmptyToken != nil else {
                    if legacyTokenResult == .notFound { kv.removeObject(forKey: Self.keyMigratingId) }
                    return
                }
                if migratingId.isEmpty {
                    migratingId = idGenerator()
                    kv.set(migratingId, forKey: Self.keyMigratingId)
                }
                // The record is written even when the token can't be moved yet, so the app still
                // knows its Hub instead of asking to pair. Token reads fall back to the old one.
                saveServersLocked([ServerRecord(id: migratingId, name: "", addresses: addresses, pinnedCA: nonEmptyCA, removedAddresses: [])])
                kv.set(migratingId, forKey: Self.keyActiveId)
            }

            // A Hub paired after an unfinished migration replaces the old one: its token and
            // certificate must never be overwritten by the old ones.
            let target = migratingId.isEmpty ? activeServerLocked() : readServersLocked().first { $0.id == migratingId }
            if let target {
                if legacyTokenResult == .error { return }
                guard migrateTokenVerifiedLocked(serverId: target.id, legacyToken: nonEmptyToken) else { return }
                var patched = target
                if patched.pinnedCA == nil { patched.pinnedCA = nonEmptyCA }
                if patched.addresses.isEmpty { patched.addresses = HubAddresses.merge(existing: [], items: items, first: true) }
                if patched != target { upsertLocked(patched, makeActive: false) }
            }

            // Only delete legacy keys after both the server record and verified token are persisted.
            clearLegacyLocked()
        }
    }

    private func clearLegacyLocked() {
        kv.removeObject(forKey: Self.legacyKeyOrigin)
        kv.removeObject(forKey: Self.legacyKeyAddresses)
        kv.removeObject(forKey: Self.legacyKeyCAPin)
        tokens.clearLegacy()
        kv.removeObject(forKey: Self.keyMigratingId)
    }

    /// Stores the Hub's CA if none is stored yet. True when the stored pin is now `fingerprint`,
    /// so of two parallel first contacts only the first one's CA counts.
    func pinIfAbsent(_ fingerprint: String) -> Bool {
        withLock {
            guard var current = activeServerLocked() else { return false }
            if let pin = current.pinnedCA { return pin == fingerprint }
            current.pinnedCA = fingerprint
            upsertLocked(current, makeActive: true)
            return true
        }
    }

    /// If another saved server already has the same pinned CA, fold `serverId` into it:
    /// keep the old name and address order, move the new token over, append any new addresses,
    /// remove the duplicate record, and make the existing server active.
    @discardableResult
    func mergeDuplicateByCA(serverId: String, fingerprint: String) -> String {
        withLock {
            let fp = fingerprint.lowercased()
            var list = readServersLocked()
            guard let newIdx = list.firstIndex(where: { $0.id == serverId }),
                  let existingIdx = list.firstIndex(where: { $0.id != serverId && ($0.pinnedCA?.lowercased() == fp) }) else {
                return serverId
            }
            let newer = list[newIdx]
            var existing = list[existingIdx]
            existing.addresses = HubAddresses.merge(existing: existing.addresses, items: newer.addresses, first: false)
            list[existingIdx] = existing
            if case .found(let newTok) = tokens.readResult(serverId: newer.id), !newTok.isEmpty {
                _ = tokens.save(newTok, serverId: existing.id)
            }
            tokens.clear(serverId: newer.id)
            list.removeAll { $0.id == newer.id }
            saveServersLocked(list)
            kv.set(existing.id, forKey: Self.keyActiveId)
            return existing.id
        }
    }

    private func migrateTokenVerifiedLocked(serverId: String, legacyToken: String?) -> Bool {
        guard let legacyToken else { return true }
        switch tokens.readResult(serverId: serverId) {
        case .found: return true // already moved, or a newer one saved since
        case .error: return false
        case .notFound: break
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
    static var migratingServerId: String? { engine.migratingServerId }
    /// Keeps a key only for a server that's still saved.
    @discardableResult
    static func saveToken(_ token: String, serverId: String) -> Bool { engine.saveToken(token, serverId: serverId) }
    @discardableResult
    static func mergeDuplicateByCA(serverId: String, fingerprint: String) -> String {
        engine.mergeDuplicateByCA(serverId: serverId, fingerprint: fingerprint)
    }
    static func activeServer() -> ServerRecord? { engine.activeServer() }
    static func server(id: String) -> ServerRecord? { engine.server(id: id) }
    static func servers() -> [ServerRecord] { engine.servers() }
    @discardableResult
    static func beginNewServer(origin: String, alt: [String] = []) -> ServerRecord {
        engine.beginNewServer(origin: origin, alt: alt)
    }
    @discardableResult
    static func switchServer(id: String) -> ServerRecord? { engine.switchServer(id: id) }
    @discardableResult
    static func renameServer(id: String, name: String) -> ServerRecord? { engine.renameServer(id: id, name: name) }
    static func removeServer(id: String) { engine.removeServer(id: id) }
    static func removeActiveServer() {
        guard let id = engine.activeServerId else { return }
        engine.removeServer(id: id)
    }
    static func displayName(for server: ServerRecord?) -> String {
        guard let server else { return "SpoolBook Hub" }
        let trimmed = server.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        if let first = server.addresses.first { return ConnectionModel.displayAddress(first) }
        return "SpoolBook Hub"
    }
    static func activePinnedCA() -> String? { engine.activeServer()?.pinnedCA }
    static func pinActiveIfAbsent(_ fingerprint: String) -> Bool { engine.pinIfAbsent(fingerprint) }
    static func pinServerIfAbsent(id: String, fingerprint: String) -> Bool {
        var ok = false
        engine.updateServer(id: id) { rec in
            if let pin = rec.pinnedCA {
                ok = (pin.lowercased() == fingerprint.lowercased())
                return rec
            }
            ok = true
            var r = rec
            r.pinnedCA = fingerprint
            return r
        }
        return ok
    }
    static func setActivePinnedCA(_ fingerprint: String?) {
        engine.updateActive { var r = $0; r.pinnedCA = fingerprint; return r }
    }
    static func setPinnedCA(serverId: String, fingerprint: String?) {
        engine.updateServer(id: serverId) { var r = $0; r.pinnedCA = fingerprint; return r }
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
    static func setNameIfBlank(serverId: String, name: String?) {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return }
        engine.updateServer(id: serverId) {
            var r = $0
            if r.name.isEmpty { r.name = trimmed }
            return r
        }
    }
}

/// Every address the active Hub answers on (its preferred one first).
enum HubAddresses {
    static let maxAddresses = 12
    /// Learned addresses stop here, so there's always room to type a few.
    static let maxLearned = 9

    struct ParsedPairLink: Equatable {
        let url: URL
        let alt: [String]
        let caPrefix: String?
    }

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

    /// Appends addresses learned from `/api/hub` to the end without changing the user's
    /// manual order, and never re-adds addresses the user explicitly removed.
    static func addLearned(_ items: [String], serverId: String? = nil) {
        let targetId = serverId ?? ServerStore.activeServerId
        guard let targetId, let current = ServerStore.server(id: targetId) else { return }
        let merged = mergeLearned(
            existing: current.addresses,
            removed: Set(current.removedAddresses),
            learned: items
        )
        guard merged != current.addresses else { return }
        ServerStore.engine.updateServer(id: targetId) { var r = $0; r.addresses = merged; return r }
    }

    /// Adds a user-entered address (after strict validation) to the active server and
    /// clears it from `removedAddresses` if it had been removed earlier.
    static func addManual(_ raw: String) -> Result<String, AddressValidationError> {
        switch ConnectionModel.validateUserAddress(raw) {
        case .failure(let err):
            return .failure(err)
        case .success(let normalized):
            if all.count >= maxAddresses, !all.contains(normalized) { return .failure(.listFull) }
            ServerStore.engine.updateActive { rec in
                let (nextAddrs, nextRemoved) = addManual(
                    existing: rec.addresses,
                    removed: Set(rec.removedAddresses),
                    address: normalized
                )
                var r = rec
                r.addresses = nextAddrs
                r.removedAddresses = Array(nextRemoved).sorted()
                return r
            }
            return .success(normalized)
        }
    }

    /// Removes an address from the active server and records it in `removedAddresses`
    /// so `/api/hub` never brings it back. Refuses to remove the last remaining address.
    static func remove(_ origin: String) {
        ServerStore.engine.updateActive { rec in
            let (nextAddrs, nextRemoved) = removeAddress(
                existing: rec.addresses,
                removed: Set(rec.removedAddresses),
                address: origin
            )
            var r = rec
            r.addresses = nextAddrs
            r.removedAddresses = Array(nextRemoved).sorted()
            return r
        }
    }

    static func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        ServerStore.engine.updateActive { rec in
            var list = rec.addresses
            var moving: [String] = []
            for idx in source.sorted(by: >) {
                if list.indices.contains(idx) {
                    moving.insert(list.remove(at: idx), at: 0)
                }
            }
            let removedBefore = source.filter { $0 < destination }.count
            let insertAt = max(0, min(destination - removedBefore, list.count))
            list.insert(contentsOf: moving, at: insertAt)
            var r = rec
            r.addresses = list
            return r
        }
    }

    static func move(fromIndex: Int, toIndex: Int) {
        ServerStore.engine.updateActive { rec in
            var r = rec
            r.addresses = reorderAddresses(rec.addresses, fromIndex: fromIndex, toIndex: toIndex)
            return r
        }
    }

    static func clear() { ServerStore.removeActiveServer() }

    static func merge(existing: [String], items: [String], first: Bool) -> [String] {
        let new = items.compactMap { normalizeOrigin($0) }
        let combined = first ? (new + existing) : (existing + new)
        var seen = Set<String>()
        return Array(combined.filter { seen.insert($0).inserted }.prefix(maxAddresses))
    }

    static func mergeLearned(existing: [String], removed: Set<String>, learned: [String]) -> [String] {
        let removedLower = Set(removed.map { $0.lowercased() })
        var seen = Set(existing.map { $0.lowercased() })
        var out = existing
        for item in learned where out.count < maxLearned {
            guard let norm = normalizeOrigin(item) else { continue }
            let key = norm.lowercased()
            if removedLower.contains(key) || !seen.insert(key).inserted { continue }
            out.append(norm)
        }
        return out
    }

    static func addManual(
        existing: [String],
        removed: Set<String>,
        address: String
    ) -> (addresses: [String], removed: Set<String>) {
        guard let norm = normalizeOrigin(address) else { return (existing, removed) }
        let key = norm.lowercased()
        let nextRemoved = Set(removed.filter { $0.lowercased() != key })
        if existing.contains(where: { $0.lowercased() == key }) {
            return (existing, nextRemoved)
        }
        return (Array((existing + [norm]).prefix(maxAddresses)), nextRemoved)
    }

    static func removeAddress(
        existing: [String],
        removed: Set<String>,
        address: String
    ) -> (addresses: [String], removed: Set<String>) {
        guard existing.count > 1 else { return (existing, removed) }
        let key = address.lowercased()
        let remaining = existing.filter { $0.lowercased() != key }
        guard remaining.count != existing.count else { return (existing, removed) }
        var nextRemoved = removed
        nextRemoved.insert(address)
        return (remaining, nextRemoved)
    }

    static func reorderAddresses(_ existing: [String], fromIndex: Int, toIndex: Int) -> [String] {
        guard existing.indices.contains(fromIndex), existing.indices.contains(toIndex), fromIndex != toIndex else {
            return existing
        }
        var out = existing
        let item = out.remove(at: fromIndex)
        out.insert(item, at: toIndex)
        return out
    }

    static func normalizeOrigin(_ item: String) -> String? {
        let trimmed = item.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let httpsPrefix = "https" + "://"
        let lower = trimmed.lowercased()
        if lower.contains("://"), !lower.hasPrefix(httpsPrefix) { return nil }
        let s = lower.hasPrefix(httpsPrefix) ? trimmed : (httpsPrefix + trimmed)
        guard let c = URLComponents(string: s), c.scheme?.lowercased() == "https",
              c.user == nil, c.password == nil,
              let rawHost = c.host?.lowercased(), !rawHost.isEmpty else { return nil }
        let unbracketed = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !unbracketed.isEmpty, !unbracketed.contains("*"),
              !ConnectionModel.isLoopbackOrUnspecifiedHost(unbracketed) else { return nil }
        let formattedHost = unbracketed.contains(":") ? "[\(unbracketed)]" : unbracketed
        let port = (c.port.map { $0 != 443 ? ":\($0)" : "" }) ?? ""
        return "\(httpsPrefix)\(formattedHost)\(port)"
    }

    /// Parses a SpoolBook pairing link: `https://<host>[:port]/pair#<token>[&alt=a,b][&ca=<hex>]`.
    /// Rejects non-HTTPS, userinfo, loopback/unspecified hosts, or malformed `&ca=`.
    static func parsePairURL(_ text: String) -> ParsedPairLink? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              c.scheme?.lowercased() == "https",
              c.user == nil, c.password == nil,
              let rawHost = c.host?.lowercased(), !rawHost.isEmpty,
              c.path == "/pair",
              let fragment = c.fragment, !fragment.isEmpty else {
            return nil
        }
        let unbracketed = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !unbracketed.isEmpty, !unbracketed.contains("*"),
              !ConnectionModel.isLoopbackOrUnspecifiedHost(unbracketed) else {
            return nil
        }
        let parts = fragment.components(separatedBy: "&")
        guard let tokenPart = parts.first, !tokenPart.isEmpty else { return nil }
        var alt: [String] = []
        var caPrefix: String? = nil
        for part in parts.dropFirst() {
            if part.hasPrefix("alt=") {
                alt = String(part.dropFirst(4))
                    .components(separatedBy: ",")
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
            } else if part.hasPrefix("ca=") {
                let raw = String(part.dropFirst(3)).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard (16...64).contains(raw.count), raw.allSatisfy(\.isHexDigit) else { return nil }
                caPrefix = raw
            }
        }
        return ParsedPairLink(url: url, alt: alt, caPrefix: caPrefix)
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

/// Probes the Hub's addresses with a 700 ms head start for the first address, then the rest
/// in parallel, reporting live per-address status.
/// Security: once a CA is pinned, ALWAYS enforces `requirePinnedCA = true` (never falls back
/// to OS system trust) and sends the Bearer token only when pinned.
enum HubProbe {
    static func probeAll(
        _ bases: [String],
        token: String? = nil,
        serverId: String? = nil,
        pinnedOverride: String? = nil,
        isPairing: Bool = false,
        isOffline: Bool = false,
        localNetworkDenied: Bool = false,
        timeout: TimeInterval = 4,
        primaryHeadStart: TimeInterval = ConnectionModel.primaryHeadStartSeconds,
        onUpdate: @MainActor @escaping (AddressProbeResult) -> Void = { _ in }
    ) async -> ProbeSummary {
        guard !bases.isEmpty else { return ProbeSummary(winner: nil, winnerInfo: nil, results: []) }
        if isOffline {
            let offlineResults = bases.map {
                AddressProbeResult(address: $0, state: .offline, detail: "No active network")
            }
            for r in offlineResults {
                if !Task.isCancelled { await onUpdate(r) }
            }
            return ProbeSummary(winner: nil, winnerInfo: nil, results: offlineResults)
        }

        let targetId = serverId ?? ServerStore.activeServerId
        let pinned = pinnedOverride ?? targetId.flatMap { ServerStore.server(id: $0)?.pinnedCA }
        let hasPin = (pinned?.isEmpty == false)
        let requirePin = !isPairing && hasPin
        let sendToken = requirePin && !(token ?? "").isEmpty

        return await probeAllWithRunner(
            bases,
            primaryHeadStart: primaryHeadStart,
            onUpdate: onUpdate
        ) { base in
            await probeOne(
                base,
                token: sendToken ? token : nil,
                serverId: targetId,
                pinnedOverride: pinned,
                isPairing: isPairing,
                requirePinnedCA: requirePin,
                localNetworkDenied: localNetworkDenied,
                timeout: timeout
            )
        }
    }

    /// Testable probe scheduler: gives `bases[0]` a `primaryHeadStart` window so the user's
    /// preferred address wins when it answers. If `bases[0]` fails fast, the rest launch
    /// immediately; if the head start expires while `bases[0]` is still running, the rest
    /// launch in parallel alongside it.
    static func probeAllWithRunner(
        _ bases: [String],
        primaryHeadStart: TimeInterval = ConnectionModel.primaryHeadStartSeconds,
        onUpdate: @MainActor @escaping (AddressProbeResult) -> Void = { _ in },
        runner: @escaping @Sendable (String) async -> AddressProbeResult
    ) async -> ProbeSummary {
        guard !bases.isEmpty else { return ProbeSummary(winner: nil, winnerInfo: nil, results: []) }
        var byAddress: [String: AddressProbeResult] = [:]
        for base in bases {
            let initial = AddressProbeResult(address: base, state: .trying)
            byAddress[base] = initial
            if !Task.isCancelled { await onUpdate(initial) }
        }

        enum GroupEvent: Sendable {
            case result(AddressProbeResult)
            case headStartExpired
        }

        var winner: String?
        var winnerInfo: (name: String?, urls: [String], paired: Bool)?

        await withTaskGroup(of: GroupEvent.self) { group in
            let primary = bases[0]
            let rest = Array(bases.dropFirst())
            var launchedRest = false

            group.addTask { .result(await runner(primary)) }

            if !rest.isEmpty {
                if primaryHeadStart <= 0 {
                    launchedRest = true
                    for base in rest {
                        group.addTask { .result(await runner(base)) }
                    }
                } else {
                    let ns = UInt64(primaryHeadStart * 1_000_000_000)
                    group.addTask {
                        try? await Task.sleep(nanoseconds: ns)
                        return .headStartExpired
                    }
                }
            }

            for await event in group {
                if Task.isCancelled { break }
                switch event {
                case .headStartExpired:
                    if !launchedRest {
                        launchedRest = true
                        for base in rest {
                            group.addTask { .result(await runner(base)) }
                        }
                    }
                case .result(let res):
                    byAddress[res.address] = res
                    await onUpdate(res)
                    if case .answered(let name, let urls, let paired) = res.state {
                        winner = res.address
                        winnerInfo = (name: name, urls: urls, paired: paired)
                        group.cancelAll()
                        return
                    }
                    // Primary failed fast -> launch the rest immediately without waiting.
                    if res.address == primary, !launchedRest, !rest.isEmpty {
                        launchedRest = true
                        for base in rest {
                            group.addTask { .result(await runner(base)) }
                        }
                    }
                }
            }
        }

        return ProbeSummary(
            winner: winner,
            winnerInfo: winnerInfo,
            results: bases.compactMap { byAddress[$0] }
        )
    }

    /// Probes every address in parallel without cancelling on the first answer (used by AddressesView).
    static func probeStatuses(
        _ bases: [String],
        token: String? = nil,
        serverId: String? = nil,
        pinnedOverride: String? = nil,
        isOffline: Bool = false,
        localNetworkDenied: Bool = false,
        timeout: TimeInterval = 4,
        onUpdate: @MainActor @escaping (AddressProbeResult) -> Void = { _ in }
    ) async {
        guard !bases.isEmpty else { return }
        if isOffline {
            for base in bases {
                await onUpdate(AddressProbeResult(address: base, state: .offline, detail: "No active network"))
            }
            return
        }
        let targetId = serverId ?? ServerStore.activeServerId
        let pinned = pinnedOverride ?? targetId.flatMap { ServerStore.server(id: $0)?.pinnedCA }
        let hasPin = (pinned?.isEmpty == false)
        let sendToken = hasPin && !(token ?? "").isEmpty
        await withTaskGroup(of: AddressProbeResult.self) { group in
            for base in bases {
                group.addTask {
                    await probeOne(
                        base,
                        token: sendToken ? token : nil,
                        serverId: targetId,
                        pinnedOverride: pinned,
                        isPairing: false,
                        requirePinnedCA: hasPin,
                        localNetworkDenied: localNetworkDenied,
                        timeout: timeout
                    )
                }
            }
            for await res in group {
                if Task.isCancelled { break }
                await onUpdate(res)
            }
        }
    }

    /// Probes a single address strictly against the pinned CA (used before saving a manually added address).
    static func probeSingle(
        _ base: String,
        token: String? = nil,
        serverId: String? = nil,
        pinnedOverride: String? = nil,
        timeout: TimeInterval = 5
    ) async -> AddressProbeResult {
        let targetId = serverId ?? ServerStore.activeServerId
        let pinned = pinnedOverride ?? targetId.flatMap { ServerStore.server(id: $0)?.pinnedCA }
        let hasPin = (pinned?.isEmpty == false)
        return await probeOne(
            base,
            token: hasPin ? token : nil,
            serverId: targetId,
            pinnedOverride: pinned,
            isPairing: false,
            requirePinnedCA: true,
            localNetworkDenied: false,
            timeout: timeout
        )
    }

    /// Quiet single-address check used while a page is open in the foreground.
    static func ping(
        _ base: String,
        serverId: String? = nil,
        pinnedOverride: String? = nil,
        timeout: TimeInterval = 4
    ) async -> Bool {
        let targetId = serverId ?? ServerStore.activeServerId
        let pinned = pinnedOverride ?? targetId.flatMap { ServerStore.server(id: $0)?.pinnedCA }
        let res = await probeOne(
            base,
            token: nil,
            serverId: targetId,
            pinnedOverride: pinned,
            isPairing: false,
            requirePinnedCA: (pinned?.isEmpty == false),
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
        serverId: String?,
        pinnedOverride: String?,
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
        let delegate = TrustDelegate(
            requirePinnedCA: requirePinnedCA,
            serverId: serverId,
            pinnedOverride: pinnedOverride
        )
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
        private let serverId: String?
        private let pinnedOverride: String?
        private let lock = NSLock()
        private var refused = false
        private var detail: String?
        private var matchedPinnedCA = false

        init(requirePinnedCA: Bool, serverId: String?, pinnedOverride: String?) {
            self.requirePinnedCA = requirePinnedCA
            self.serverId = serverId
            self.pinnedOverride = pinnedOverride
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
            let result = HubTrust.check(
                trust,
                host: challenge.protectionSpace.host,
                requirePinnedCA: requirePinnedCA,
                serverId: serverId,
                pinnedOverride: pinnedOverride
            )
            record(result)
            switch result.verdict {
            case .trusted: return (.useCredential, URLCredential(trust: trust))
            case .system: return (.performDefaultHandling, nil)
            case .refused: return (.cancelAuthenticationChallenge, nil)
            }
        }
    }
}
