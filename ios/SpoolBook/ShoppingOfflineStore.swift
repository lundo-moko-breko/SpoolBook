import CryptoKit
import Foundation

struct ShoppingOfflineMeta: Equatable {
    let hasCopy: Bool
    let sizeBytes: Int64
    let savedAt: String?
    let pendingCount: Int
    let enabled: Bool
    let queueError: Bool

    init(
        hasCopy: Bool,
        sizeBytes: Int64,
        savedAt: String?,
        pendingCount: Int,
        enabled: Bool,
        queueError: Bool = false
    ) {
        self.hasCopy = hasCopy
        self.sizeBytes = sizeBytes
        self.savedAt = savedAt
        self.pendingCount = pendingCount
        self.enabled = enabled
        self.queueError = queueError
    }
}

/// Per-server storage for the allow-listed offline Shopping copy and pending delta queue.
/// - One copy and one queue per paired server (`serverId` hashed with SHA-256).
/// - Uses iOS `FileProtectionType.completeUntilFirstUserAuthentication` and excludes files from backup.
/// - Accepts writes ONLY from the active paired Hub origin on the main frame.
/// - Enforces a strict 2 MiB size limit.
/// - On/off switch defaults to ON; turning OFF deletes the copy immediately.
/// - Unreadable queue files fail closed (never treated as empty) so edits are not overwritten.
final class ShoppingOfflineStore {
    static let maxCopyBytes = 2 * 1024 * 1024 // 2 MiB
    static let shared = ShoppingOfflineStore()

    let baseDir: URL
    private let lock = NSLock()

    init(baseDir: URL? = nil) {
        if let baseDir {
            self.baseDir = baseDir
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.baseDir = appSupport.appendingPathComponent("shopping_offline", isDirectory: true)
        }
        Self.ensureProtectedDir(self.baseDir)
    }

    static func normalizeOrigin(_ raw: String?) -> String? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty,
              let components = URLComponents(string: raw),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(),
              scheme == "https" || scheme == "http" else {
            return nil
        }
        let defaultPort = scheme == "https" ? 443 : 80
        let portPart: String
        if let port = components.port, port != defaultPort {
            portPart = ":\(port)"
        } else {
            portPart = ""
        }
        return "\(scheme)://\(host)\(portPart)"
    }

    private static func hashServerId(_ serverId: String) -> String {
        let digest = SHA256.hash(data: Data(serverId.utf8))
        return digest.prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    private static func ensureProtectedDir(_ dir: URL) {
        let fm = FileManager.default
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [
                .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
            ])
        }
        var mutable = dir
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutable.setResourceValues(values)
    }

    private static func writeProtected(_ data: Data, to url: URL) throws {
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        var mutable = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? mutable.setResourceValues(values)
    }

    private func serverDir(_ serverId: String) -> URL {
        baseDir.appendingPathComponent(Self.hashServerId(serverId), isDirectory: true)
    }

    private func copyFile(_ serverId: String) -> URL {
        serverDir(serverId).appendingPathComponent("copy.json")
    }

    private func queueFile(_ serverId: String) -> URL {
        serverDir(serverId).appendingPathComponent("queue.json")
    }

    private func prefsFile(_ serverId: String) -> URL {
        serverDir(serverId).appendingPathComponent("prefs.json")
    }

    private func isEnabledUnlocked(serverId: String) -> Bool {
        let url = prefsFile(serverId)
        guard let data = try? Data(contentsOf: url),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let enabled = obj["enabled"] as? Bool else {
            return true // ON by default
        }
        return enabled
    }

    func isEnabled(serverId: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return isEnabledUnlocked(serverId: serverId)
    }

    func setEnabled(serverId: String, enabled: Bool) {
        lock.lock(); defer { lock.unlock() }
        setEnabledUnlocked(serverId: serverId, enabled: enabled)
    }

    private func setEnabledUnlocked(serverId: String, enabled: Bool) {
        let dir = serverDir(serverId)
        Self.ensureProtectedDir(dir)
        let data = try? JSONSerialization.data(withJSONObject: ["enabled": enabled])
        if let data {
            try? Self.writeProtected(data, to: prefsFile(serverId))
        }
        if !enabled {
            try? FileManager.default.removeItem(at: copyFile(serverId))
        }
    }

    /// Saves an offline copy ONLY if enabled, on the main frame, from the expected Hub origin, and <= 2 MiB.
    @discardableResult
    func saveCopy(
        serverId: String,
        expectedOrigin: String,
        sourceOrigin: String?,
        isMainFrame: Bool,
        json: String
    ) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard isEnabledUnlocked(serverId: serverId), isMainFrame else { return false }
        guard let expected = Self.normalizeOrigin(expectedOrigin),
              let actual = Self.normalizeOrigin(sourceOrigin),
              expected == actual else {
            return false
        }
        let raw = Data(json.utf8)
        guard !raw.isEmpty, raw.count <= Self.maxCopyBytes else { return false }
        let dir = serverDir(serverId)
        Self.ensureProtectedDir(dir)
        do {
            try Self.writeProtected(raw, to: copyFile(serverId))
            return true
        } catch {
            return false
        }
    }

    private func readCopyUnlocked(serverId: String) -> String? {
        guard isEnabledUnlocked(serverId: serverId) else { return nil }
        guard let data = try? Data(contentsOf: copyFile(serverId)) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func readCopy(serverId: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        return readCopyUnlocked(serverId: serverId)
    }

    /// Returns `[]` only when the file does not exist yet. Returns `nil` when it exists but is unreadable.
    private func readQueueArrayStrictUnlocked(serverId: String) -> [[String: Any]]? {
        let url = queueFile(serverId)
        if !FileManager.default.fileExists(atPath: url.path) {
            return []
        }
        guard let data = try? Data(contentsOf: url),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
            return nil
        }
        return arr
    }

    func readQueueStrict(serverId: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        guard let arr = readQueueArrayStrictUnlocked(serverId: serverId),
              let out = try? JSONSerialization.data(withJSONObject: arr),
              let str = String(data: out, encoding: .utf8) else {
            return nil
        }
        return str
    }

    func readQueue(serverId: String) -> String {
        readQueueStrict(serverId: serverId) ?? "null"
    }

    @discardableResult
    func enqueueEntry(serverId: String, entryJson: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let entryData = entryJson.data(using: .utf8),
              let entry = (try? JSONSerialization.jsonObject(with: entryData)) as? [String: Any],
              let entryId = (entry["entry_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !entryId.isEmpty else {
            return false
        }
        guard var items = readQueueArrayStrictUnlocked(serverId: serverId) else {
            return false
        }
        if items.contains(where: { ($0["entry_id"] as? String) == entryId }) {
            return true // Idempotent
        }
        items.append(entry)
        guard let raw = try? JSONSerialization.data(withJSONObject: items),
              raw.count <= Self.maxCopyBytes else {
            return false
        }
        let dir = serverDir(serverId)
        Self.ensureProtectedDir(dir)
        do {
            try Self.writeProtected(raw, to: queueFile(serverId))
            return true
        } catch {
            return false
        }
    }

    @discardableResult
    func confirmEntry(serverId: String, entryId: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let items = readQueueArrayStrictUnlocked(serverId: serverId) else {
            return false
        }
        let next = items.filter { ($0["entry_id"] as? String) != entryId }
        guard let raw = try? JSONSerialization.data(withJSONObject: next) else { return false }
        let dir = serverDir(serverId)
        Self.ensureProtectedDir(dir)
        do {
            try Self.writeProtected(raw, to: queueFile(serverId))
            return true
        } catch {
            return false
        }
    }

    func meta(serverId: String) -> ShoppingOfflineMeta {
        lock.lock(); defer { lock.unlock() }
        let enabled = isEnabledUnlocked(serverId: serverId)
        let cf = copyFile(serverId)
        let attrs = try? FileManager.default.attributesOfItem(atPath: cf.path)
        let hasCopy = enabled && attrs != nil
        let sizeBytes = hasCopy ? ((attrs?[.size] as? NSNumber)?.int64Value ?? 0) : 0
        var savedAt: String? = nil
        if hasCopy, let text = readCopyUnlocked(serverId: serverId), let data = text.data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let raw = obj["savedAt"] as? String, !raw.isEmpty {
            savedAt = raw
        }
        let queueArr = readQueueArrayStrictUnlocked(serverId: serverId)
        return ShoppingOfflineMeta(
            hasCopy: hasCopy,
            sizeBytes: sizeBytes,
            savedAt: savedAt,
            pendingCount: queueArr?.count ?? 0,
            enabled: enabled,
            queueError: queueArr == nil
        )
    }

    /// Deletes the copy and queue for `serverId` and turns the switch OFF so it stays off.
    func removeData(serverId: String) {
        lock.lock(); defer { lock.unlock() }
        try? FileManager.default.removeItem(at: copyFile(serverId))
        try? FileManager.default.removeItem(at: queueFile(serverId))
        setEnabledUnlocked(serverId: serverId, enabled: false)
    }

    func removeServer(serverId: String) {
        lock.lock(); defer { lock.unlock() }
        try? FileManager.default.removeItem(at: serverDir(serverId))
    }

    func resetAll() {
        lock.lock(); defer { lock.unlock() }
        try? FileManager.default.removeItem(at: baseDir)
    }
}
