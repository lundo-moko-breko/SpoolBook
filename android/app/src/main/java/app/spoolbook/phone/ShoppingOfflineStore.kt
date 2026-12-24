package app.spoolbook.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encryption abstraction so JVM unit tests run without Android Keystore.
 * Production uses [AndroidKeystoreCipher] (AES-256-GCM, zero extra dependencies).
 */
interface OfflineCipher {
    fun encrypt(plain: ByteArray): ByteArray
    fun decrypt(blob: ByteArray): ByteArray?
}

class AndroidKeystoreCipher(private val alias: String = "spoolbook_shopping_offline_v1") : OfflineCipher {
    private val key: SecretKey by lazy {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(alias, null) as? SecretKey
        if (existing != null) return@lazy existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        gen.generateKey()
    }

    override fun encrypt(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val ct = cipher.doFinal(plain)
        return ByteBuffer.allocate(4 + iv.size + ct.size)
            .putInt(iv.size)
            .put(iv)
            .put(ct)
            .array()
    }

    override fun decrypt(blob: ByteArray): ByteArray? = runCatching {
        val buf = ByteBuffer.wrap(blob)
        val ivLen = buf.int
        if (ivLen <= 0 || ivLen > 32) return null
        val iv = ByteArray(ivLen)
        buf.get(iv)
        val ct = ByteArray(buf.remaining())
        buf.get(ct)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        cipher.doFinal(ct)
    }.getOrNull()
}

data class ShoppingOfflineMeta(
    val hasCopy: Boolean,
    val sizeBytes: Long,
    val savedAt: String?,
    val pendingCount: Int,
    val enabled: Boolean,
    val queueError: Boolean = false,
)

/**
 * Per-server encrypted storage for the offline Shopping copy and pending delta queue.
 * - One copy and one queue per paired server (`serverId` hashed with SHA-256).
 * - Accepts writes ONLY from the active paired Hub origin on the main frame.
 * - Enforces a strict size limit ([MAX_COPY_BYTES]).
 * - On/off switch defaults to ON; turning OFF deletes the copy immediately.
 * - Unreadable queue files fail closed (never treated as empty) so edits are not overwritten.
 * - Stored under `noBackupFilesDir` so Android backup and device transfer exclude it.
 */
class ShoppingOfflineStore(
    private val baseDir: File,
    private val cipher: OfflineCipher,
) {
    companion object {
        const val MAX_COPY_BYTES = 2 * 1024 * 1024 // 2 MiB

        fun forContext(context: Context): ShoppingOfflineStore =
            ShoppingOfflineStore(
                baseDir = File(context.noBackupFilesDir, "shopping_offline"),
                cipher = AndroidKeystoreCipher(),
            )

        /** Normalized `scheme://host[:port]` origin string, or null if invalid. */
        fun normalizeOrigin(url: String?): String? {
            if (url.isNullOrBlank()) return null
            val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
            val scheme = uri.scheme?.lowercase() ?: return null
            val host = uri.host?.lowercase() ?: return null
            val defaultPort = when (scheme) {
                "https" -> 443
                "http" -> 80
                else -> return null
            }
            val port = if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"
            return "$scheme://$host$port"
        }

        private fun hashServerId(serverId: String): String {
            val bytes = MessageDigest.getInstance("SHA-256").digest(serverId.toByteArray(Charsets.UTF_8))
            return bytes.take(16).joinToString("") { "%02x".format(it) }
        }
    }

    private fun serverDir(serverId: String): File = File(baseDir, hashServerId(serverId))
    private fun copyFile(serverId: String): File = File(serverDir(serverId), "copy.bin")
    private fun queueFile(serverId: String): File = File(serverDir(serverId), "queue.bin")
    private fun prefsFile(serverId: String): File = File(serverDir(serverId), "prefs.json")

    private fun writeAtomic(target: File, bytes: ByteArray) {
        val parent = target.parentFile ?: return
        parent.mkdirs()
        val tmp = File(parent, "${target.name}.tmp")
        tmp.writeBytes(bytes)
        try {
            java.nio.file.Files.move(
                tmp.toPath(),
                target.toPath(),
                java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                java.nio.file.StandardCopyOption.ATOMIC_MOVE,
            )
        } catch (_: Exception) {
            try {
                java.nio.file.Files.move(
                    tmp.toPath(),
                    target.toPath(),
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                )
            } catch (_: Exception) {
                if (target.exists()) target.delete()
                if (!tmp.renameTo(target)) {
                    target.writeBytes(bytes)
                    tmp.delete()
                }
            }
        }
    }

    @Synchronized
    fun isEnabled(serverId: String): Boolean {
        val f = prefsFile(serverId)
        if (!f.isFile) return true // ON by default
        return runCatching { JSONObject(f.readText(Charsets.UTF_8)).optBoolean("enabled", true) }
            .getOrDefault(true)
    }

    @Synchronized
    fun setEnabled(serverId: String, enabled: Boolean) {
        val bytes = JSONObject().put("enabled", enabled).toString().toByteArray(Charsets.UTF_8)
        writeAtomic(prefsFile(serverId), bytes)
        if (!enabled) {
            copyFile(serverId).delete()
        }
    }

    /**
     * Saves an offline copy ONLY if:
     * - offline Shopping is enabled for [serverId],
     * - [isMainFrame] is true,
     * - [sourceOrigin] matches [expectedOrigin],
     * - UTF-8 size is <= [MAX_COPY_BYTES].
     */
    @Synchronized
    fun saveCopy(
        serverId: String,
        expectedOrigin: String,
        sourceOrigin: String?,
        isMainFrame: Boolean,
        json: String,
    ): Boolean {
        if (!isEnabled(serverId)) return false
        if (!isMainFrame) return false
        val expected = normalizeOrigin(expectedOrigin) ?: return false
        val actual = normalizeOrigin(sourceOrigin) ?: return false
        if (expected != actual) return false
        val raw = json.toByteArray(Charsets.UTF_8)
        if (raw.isEmpty() || raw.size > MAX_COPY_BYTES) return false

        writeAtomic(copyFile(serverId), cipher.encrypt(raw))
        return true
    }

    @Synchronized
    fun readCopy(serverId: String): String? {
        if (!isEnabled(serverId)) return null
        val f = copyFile(serverId)
        if (!f.isFile) return null
        val dec = cipher.decrypt(f.readBytes()) ?: return null
        return dec.toString(Charsets.UTF_8)
    }

    /**
     * Reads and parses the queue file strictly.
     * Returns an empty [JSONArray] only when no queue file exists yet.
     * Returns `null` when the file exists but cannot be decrypted or parsed.
     */
    private fun readQueueArrayStrict(serverId: String): JSONArray? {
        val f = queueFile(serverId)
        if (!f.isFile) return JSONArray()
        val raw = runCatching { f.readBytes() }.getOrNull() ?: return null
        val dec = cipher.decrypt(raw) ?: return null
        val text = dec.toString(Charsets.UTF_8)
        return runCatching { JSONArray(text) }.getOrNull()
    }

    /** Returns the queue JSON array string, or `null` when the stored queue is unreadable. */
    @Synchronized
    fun readQueueStrict(serverId: String): String? = readQueueArrayStrict(serverId)?.toString()

    /** Returns the queue JSON array string, or `"null"` when unreadable. */
    @Synchronized
    fun readQueue(serverId: String): String = readQueueStrict(serverId) ?: "null"

    @Synchronized
    fun enqueueEntry(serverId: String, entryJson: String): Boolean {
        val entry = runCatching { JSONObject(entryJson) }.getOrNull() ?: return false
        val entryId = entry.optString("entry_id", "").trim()
        if (entryId.isEmpty()) return false
        val arr = readQueueArrayStrict(serverId) ?: return false
        for (i in 0 until arr.length()) {
            if (arr.optJSONObject(i)?.optString("entry_id") == entryId) {
                return true // Already queued (idempotent).
            }
        }
        arr.put(entry)
        val raw = arr.toString().toByteArray(Charsets.UTF_8)
        if (raw.size > MAX_COPY_BYTES) return false
        writeAtomic(queueFile(serverId), cipher.encrypt(raw))
        return true
    }

    @Synchronized
    fun confirmEntry(serverId: String, entryId: String): Boolean {
        val arr = readQueueArrayStrict(serverId) ?: return false
        val next = JSONArray()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            if (obj.optString("entry_id") != entryId) next.put(obj)
        }
        writeAtomic(queueFile(serverId), cipher.encrypt(next.toString().toByteArray(Charsets.UTF_8)))
        return true
    }

    @Synchronized
    fun meta(serverId: String): ShoppingOfflineMeta {
        val cf = copyFile(serverId)
        val enabled = isEnabled(serverId)
        val hasCopy = cf.isFile && enabled
        val sizeBytes = if (hasCopy) cf.length() else 0L
        val savedAt = if (hasCopy) {
            runCatching { JSONObject(readCopy(serverId) ?: "{}").optString("savedAt").ifBlank { null } }
                .getOrNull()
        } else {
            null
        }
        val queueArr = readQueueArrayStrict(serverId)
        return ShoppingOfflineMeta(
            hasCopy = hasCopy,
            sizeBytes = sizeBytes,
            savedAt = savedAt,
            pendingCount = queueArr?.length() ?: 0,
            enabled = enabled,
            queueError = queueArr == null,
        )
    }

    /** Deletes the copy and queue for [serverId] and turns the switch OFF so it stays off. */
    @Synchronized
    fun removeData(serverId: String) {
        copyFile(serverId).delete()
        queueFile(serverId).delete()
        setEnabled(serverId, false)
    }

    @Synchronized
    fun removeServer(serverId: String) {
        serverDir(serverId).deleteRecursively()
    }

    @Synchronized
    fun resetAll() {
        baseDir.deleteRecursively()
    }
}
