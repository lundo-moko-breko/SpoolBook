import CryptoKit
import Foundation

struct ShoppingOfflineMeta: Equatable {
    let hasCopy: Bool
    let sizeBytes: Int64
    let savedAt: String?
    let pendingCount: Int
    let enabled: Bool
}

/// Per-server storage for the allow-listed offline Shopping copy and pending delta queue.
/// - One copy and one queue per paired server (`serverId` hashed with SHA-256).
/// - Uses iOS `FileProtectionType.completeUntilFirstUserAuthentication` and excludes files from backup.
/// - Accepts writes ONLY from the active paired Hub origin on the main frame.
/// - Enforces a strict 2 MiB size limit.
/// - On/off switch defaults to ON; turning OFF deletes the copy immediately.
final class ShoppingOfflineStore {
    static let maxCopyBytes = 2 * 1024 * 1024 // 2 MiB
    static let shared = ShoppingOfflineStore()

    let baseDir: URL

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

    func isEnabled(serverId: String) -> Bool {
        let url = prefsFile(serverId)
        guard let data = try? Data(contentsOf: url),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let enabled = obj["enabled"] as? Bool else {
            return true // ON by default
        }
        return enabled
    }

    func setEnabled(serverId: String, enabled: Bool) {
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
        guard isEnabled(serverId), isMainFrame else { return false }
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

    func readCopy(serverId: String) -> String? {
        guard isEnabled(serverId) else { return nil }
        guard let data = try? Data(contentsOf: copyFile(serverId)) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func readQueue(serverId: String) -> String {
        guard let data = try? Data(contentsOf: queueFile(serverId)),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]],
              let out = try? JSONSerialization.data(withJSONObject: arr),
              let str = String(data: out, encoding: .utf8) else {
            return "[]"
        }
        return str
    }

    @discardableResult
    func enqueueEntry(serverId: String, entryJson: String) -> Bool {
        guard let entryData = entryJson.data(using: .utf8),
              let entry = (try? JSONSerialization.jsonObject(with: entryData)) as? [String: Any],
              let entryId = (entry["entry_id"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !entryId.isEmpty else {
            return false
        }
        var items = readQueueArray(serverId: serverId)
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
        let next = readQueueArray(serverId: serverId).filter { ($0["entry_id"] as? String) != entryId }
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
        let enabled = isEnabled(serverId)
        let cf = copyFile(serverId)
        let attrs = try? FileManager.default.attributesOfItem(atPath: cf.path)
        let hasCopy = enabled && attrs != nil
        let sizeBytes = hasCopy ? ((attrs?[.size] as? NSNumber)?.int64Value ?? 0) : 0
        var savedAt: String? = nil
        if hasCopy, let text = readCopy(serverId), let data = text.data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let raw = obj["savedAt"] as? String, !raw.isEmpty {
            savedAt = raw
        }
        let pendingCount = readQueueArray(serverId: serverId).count
        return ShoppingOfflineMeta(
            hasCopy: hasCopy,
            sizeBytes: sizeBytes,
            savedAt: savedAt,
            pendingCount: pendingCount,
            enabled: enabled
        )
    }

    func removeServer(serverId: String) {
        try? FileManager.default.removeItem(at: serverDir(serverId))
    }

    func resetAll() {
        try? FileManager.default.removeItem(at: baseDir)
    }

    private func readQueueArray(serverId: String) -> [[String: Any]] {
        guard let data = try? Data(contentsOf: queueFile(serverId)),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
            return []
        }
        return arr
    }
}
