package app.spoolbook.phone

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Mirrors ios/SpoolBook/HubStore.swift:
 * - [ServerRecord] & [ServerStoreEngine]: thread-safe per-server storage with verified,
 *   crash-safe migration from legacy single-server keys.
 * - [TokenStore]: keeps each server's pairing token encrypted in Android Keystore under its id.
 * - [HubAddresses]: active server's ordered addresses & URL normalization helpers.
 * - [HubProbe]: cancellable parallel probe with live per-address status and pinned-CA token gating.
 */
data class ServerRecord(
    val id: String,
    val name: String = "",
    val addresses: List<String> = emptyList(),
    val pinnedCA: String? = null,
    val removedAddresses: List<String> = emptyList(),
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("addresses", JSONArray(addresses))
        if (pinnedCA != null) put("pinnedCA", pinnedCA) else put("pinnedCA", JSONObject.NULL)
        put("removedAddresses", JSONArray(removedAddresses))
    }

    companion object {
        fun fromJson(obj: JSONObject): ServerRecord? {
            val id = obj.optString("id", "").trim()
            if (id.isEmpty()) return null
            val name = obj.optString("name", "")
            val addrs = obj.optJSONArray("addresses")?.let { arr ->
                List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
            } ?: emptyList()
            val ca = if (obj.isNull("pinnedCA")) null else obj.optString("pinnedCA", "").ifBlank { null }
            val removed = obj.optJSONArray("removedAddresses")?.let { arr ->
                List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
            } ?: emptyList()
            return ServerRecord(
                id = id,
                name = name,
                addresses = addrs,
                pinnedCA = ca,
                removedAddresses = removed,
            )
        }
    }
}

sealed class TokenReadResult {
    data class Found(val token: String) : TokenReadResult()
    data object NotFound : TokenReadResult()
    data object Error : TokenReadResult()
}

/** Minimal key-value abstraction so [ServerStoreEngine] is unit-testable without Android Context. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

/** Minimal token storage abstraction for per-server and legacy token migration. */
interface TokenBackend {
    fun readResult(serverId: String): TokenReadResult
    fun save(serverId: String, token: String): Boolean
    fun clear(serverId: String)
    fun readLegacyResult(): TokenReadResult
    fun clearLegacy()

    fun read(serverId: String): String? = (readResult(serverId) as? TokenReadResult.Found)?.token
    fun readLegacy(): String? = (readLegacyResult() as? TokenReadResult.Found)?.token
}

private class PrefsKeyValueStore(private val prefs: SharedPreferences) : KeyValueStore {
    override fun getString(key: String): String? = prefs.getString(key, null)
    override fun putString(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }
    override fun remove(key: String) {
        prefs.edit().remove(key).apply()
    }
}

object TokenStore : TokenBackend {
    private const val PREFS = "spoolbook_hub_token"
    private const val KEY_LEGACY_TOKEN = "token_enc"
    private const val KEY_PREFIX = "token_enc_"
    private const val KEY_ALIAS = "app.spoolbook.phone.hub.token"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    /** Active server's pairing token; falls back to legacy token only for the migrating server. */
    fun read(): String? {
        val id = ServerStore.activeServerId ?: return null
        return when (val res = readResult(id)) {
            is TokenReadResult.Found -> res.token
            is TokenReadResult.NotFound, is TokenReadResult.Error -> {
                if (ServerStore.migratingServerId == id) readLegacy() else null
            }
        }
    }

    fun save(token: String): Boolean {
        val id = ServerStore.activeServerId ?: return false
        return save(id, token)
    }

    fun clear() {
        val id = ServerStore.activeServerId
        if (id != null) clear(id)
        clearLegacy()
    }

    override fun readResult(serverId: String): TokenReadResult = readKeyResult("$KEY_PREFIX$serverId")

    override fun save(serverId: String, token: String): Boolean = saveKey("$KEY_PREFIX$serverId", token)

    override fun clear(serverId: String) {
        if (::prefs.isInitialized) {
            prefs.edit().remove("$KEY_PREFIX$serverId").commit()
        }
    }

    override fun readLegacyResult(): TokenReadResult = readKeyResult(KEY_LEGACY_TOKEN)

    override fun clearLegacy() {
        if (::prefs.isInitialized) {
            prefs.edit().remove(KEY_LEGACY_TOKEN).commit()
        }
    }

    private fun readKeyResult(key: String): TokenReadResult {
        if (!::prefs.isInitialized) return TokenReadResult.NotFound
        if (!prefs.contains(key)) return TokenReadResult.NotFound
        val stored = prefs.getString(key, null) ?: return TokenReadResult.NotFound
        val parts = stored.split(":", limit = 2)
        if (parts.size != 2) return TokenReadResult.Error
        return try {
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val ct = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            TokenReadResult.Found(String(cipher.doFinal(ct), Charsets.UTF_8))
        } catch (_: Exception) {
            TokenReadResult.Error
        }
    }

    private fun saveKey(key: String, token: String): Boolean {
        if (!::prefs.isInitialized) return false
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
            val ct = Base64.encodeToString(cipher.doFinal(token.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
            prefs.edit().putString(key, "$iv:$ct").commit()
        } catch (_: Exception) {
            false
        }
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }
}

/**
 * Thread-safe per-server storage engine. Holds a list of [ServerRecord]s and an [activeServerId].
 * Migrates legacy single-server keys (`hubOrigin`, `hubAddresses`, `hubCAPin`, legacy token)
 * automatically, verifying token read-back before removing any legacy keys.
 */
class ServerStoreEngine(
    private val store: KeyValueStore,
    private val legacyAddrStore: KeyValueStore,
    private val legacyTrustStore: KeyValueStore,
    private val tokens: TokenBackend,
    private val idGenerator: () -> String = { UUID.randomUUID().toString() },
) {
    companion object {
        const val KEY_SERVERS = "servers_v1"
        const val KEY_ACTIVE_ID = "activeServerId"
        const val KEY_MIGRATING_ID = "migratingServerId"

        const val LEGACY_KEY_ORIGIN = "hubOrigin"
        const val LEGACY_KEY_LIST = "hubAddresses"
        const val LEGACY_KEY_CA_PIN = "hubCAPin"
    }

    private val lock = Any()

    var activeServerId: String?
        get() = synchronized(lock) { store.getString(KEY_ACTIVE_ID)?.ifBlank { null } }
        set(value) = synchronized(lock) {
            if (value.isNullOrBlank()) store.remove(KEY_ACTIVE_ID)
            else store.putString(KEY_ACTIVE_ID, value)
        }

    fun servers(): List<ServerRecord> = synchronized(lock) { readServersLocked() }

    private fun readServersLocked(): List<ServerRecord> {
        val raw = store.getString(KEY_SERVERS) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { ServerRecord.fromJson(arr.getJSONObject(it)) }
        }.getOrDefault(emptyList())
    }

    private fun saveServersLocked(list: List<ServerRecord>) {
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        store.putString(KEY_SERVERS, arr.toString())
    }

    fun activeServer(): ServerRecord? = synchronized(lock) { activeServerLocked() }

    private fun activeServerLocked(): ServerRecord? {
        val list = readServersLocked()
        if (list.isEmpty()) return null
        val id = store.getString(KEY_ACTIVE_ID)?.ifBlank { null }
        return list.firstOrNull { it.id == id } ?: list.first()
    }

    val migratingServerId: String?
        get() = synchronized(lock) { store.getString(KEY_MIGRATING_ID)?.ifBlank { null } }

    fun readActiveToken(): String? = synchronized(lock) {
        val id = store.getString(KEY_ACTIVE_ID)?.ifBlank { null } ?: return null
        when (val res = tokens.readResult(id)) {
            is TokenReadResult.Found -> res.token
            is TokenReadResult.NotFound, is TokenReadResult.Error -> {
                val migrating = store.getString(KEY_MIGRATING_ID)?.ifBlank { null }
                if (migrating != null && migrating == id) tokens.readLegacy() else null
            }
        }
    }

    fun upsert(record: ServerRecord, makeActive: Boolean = false) = synchronized(lock) {
        upsertLocked(record, makeActive)
    }

    private fun upsertLocked(record: ServerRecord, makeActive: Boolean) {
        val list = readServersLocked().toMutableList()
        val idx = list.indexOfFirst { it.id == record.id }
        if (idx >= 0) list[idx] = record else list.add(record)
        saveServersLocked(list)
        if (makeActive || store.getString(KEY_ACTIVE_ID).isNullOrBlank()) {
            store.putString(KEY_ACTIVE_ID, record.id)
        }
    }

    fun updateActive(transform: (ServerRecord) -> ServerRecord): ServerRecord? = synchronized(lock) {
        val current = activeServerLocked() ?: return null
        val updated = transform(current)
        upsertLocked(updated, makeActive = true)
        updated
    }

    fun server(id: String): ServerRecord? = synchronized(lock) {
        readServersLocked().firstOrNull { it.id == id }
    }

    fun readToken(serverId: String): String? = synchronized(lock) {
        when (val res = tokens.readResult(serverId)) {
            is TokenReadResult.Found -> res.token
            is TokenReadResult.NotFound, is TokenReadResult.Error -> {
                val migrating = store.getString(KEY_MIGRATING_ID)?.ifBlank { null }
                if (migrating != null && migrating == serverId) tokens.readLegacy() else null
            }
        }
    }

    fun saveToken(serverId: String, token: String): Boolean = synchronized(lock) {
        if (readServersLocked().none { it.id == serverId }) return@synchronized false
        tokens.save(serverId, token)
    }

    fun switchServer(id: String): ServerRecord? = synchronized(lock) {
        val target = readServersLocked().firstOrNull { it.id == id } ?: return@synchronized null
        store.putString(KEY_ACTIVE_ID, target.id)
        target
    }

    fun renameServer(id: String, name: String): ServerRecord? =
        updateServer(id) { it.copy(name = name.trim()) }

    fun updateServer(id: String, transform: (ServerRecord) -> ServerRecord): ServerRecord? = synchronized(lock) {
        val list = readServersLocked().toMutableList()
        val idx = list.indexOfFirst { it.id == id }
        if (idx < 0) return@synchronized null
        val updated = transform(list[idx])
        list[idx] = updated
        saveServersLocked(list)
        updated
    }

    fun removeServer(id: String) = synchronized(lock) {
        tokens.clear(id)
        // Reset before the migration finished: the old keys must not bring this Hub back.
        if (store.getString(KEY_MIGRATING_ID) == id) clearLegacyLocked()
        val remaining = readServersLocked().filter { it.id != id }
        saveServersLocked(remaining)
        if (store.getString(KEY_ACTIVE_ID) == id) {
            val next = remaining.firstOrNull()?.id
            if (next != null) store.putString(KEY_ACTIVE_ID, next) else store.remove(KEY_ACTIVE_ID)
        }
    }

    fun beginNewServer(origin: String, alt: List<String> = emptyList()): ServerRecord = synchronized(lock) {
        val addresses = HubAddresses.mergeAddresses(emptyList(), listOf(origin) + alt, first = true)
        val record = ServerRecord(
            id = idGenerator(),
            name = "",
            addresses = addresses,
            pinnedCA = null,
            removedAddresses = emptyList(),
        )
        upsertLocked(record, makeActive = true)
        record
    }

    /**
     * Moves legacy single-server state into [ServerRecord] + per-server token storage.
     * Safe to interrupt and re-run at any point: if reading the legacy token fails (other than
     * not-found), or saving/verifying the new token fails, ALL legacy keys are preserved for
     * the next start (and reads fall back to the legacy token in the meantime).
     */
    fun migrateIfNeeded() = synchronized(lock) {
        val legacyOrigin = legacyAddrStore.getString(LEGACY_KEY_ORIGIN)?.trim().orEmpty()
        val legacyListRaw = legacyAddrStore.getString(LEGACY_KEY_LIST)
        val legacyAddresses = legacyListRaw?.let { raw ->
            runCatching {
                val arr = JSONArray(raw)
                List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
            }.getOrDefault(emptyList())
        } ?: emptyList()
        val legacyCa = legacyTrustStore.getString(LEGACY_KEY_CA_PIN)?.trim()?.ifEmpty { null }
        val legacyTokenResult = tokens.readLegacyResult()

        val legacyToken = (legacyTokenResult as? TokenReadResult.Found)?.token?.ifEmpty { null }

        val legacyItems = buildList {
            if (legacyOrigin.isNotEmpty()) add(legacyOrigin)
            addAll(legacyAddresses)
        }
        var migratingId = store.getString(KEY_MIGRATING_ID)?.ifBlank { null }
        if (readServersLocked().isEmpty()) {
            val addresses = HubAddresses.mergeAddresses(emptyList(), legacyItems, first = true)
            if (addresses.isEmpty() && legacyCa == null && legacyToken == null) {
                if (legacyTokenResult is TokenReadResult.NotFound) store.remove(KEY_MIGRATING_ID)
                return@synchronized
            }
            val id = migratingId ?: idGenerator().also { store.putString(KEY_MIGRATING_ID, it) }
            migratingId = id
            // The record is written even when the token can't be moved yet, so the app still
            // knows its Hub instead of asking to pair. Token reads fall back to the old one.
            saveServersLocked(
                listOf(ServerRecord(id = id, name = "", addresses = addresses, pinnedCA = legacyCa, removedAddresses = emptyList())),
            )
            store.putString(KEY_ACTIVE_ID, id)
        }

        // A Hub paired after an unfinished migration replaces the old one: its token and
        // certificate must never be overwritten by the old ones.
        val target = if (migratingId == null) activeServerLocked() else readServersLocked().firstOrNull { it.id == migratingId }
        if (target != null) {
            if (legacyTokenResult is TokenReadResult.Error) return@synchronized
            if (!migrateTokenVerifiedLocked(target.id, legacyToken)) return@synchronized
            val patched = target.copy(
                pinnedCA = target.pinnedCA ?: legacyCa,
                addresses = target.addresses.ifEmpty { HubAddresses.mergeAddresses(emptyList(), legacyItems, first = true) },
            )
            if (patched != target) upsertLocked(patched, makeActive = false)
        }

        // Only delete legacy keys after both the server record and verified token are persisted.
        clearLegacyLocked()
    }

    private fun clearLegacyLocked() {
        legacyAddrStore.remove(LEGACY_KEY_ORIGIN)
        legacyAddrStore.remove(LEGACY_KEY_LIST)
        legacyTrustStore.remove(LEGACY_KEY_CA_PIN)
        tokens.clearLegacy()
        store.remove(KEY_MIGRATING_ID)
    }

    /**
     * Stores the Hub's CA if none is stored yet. True when the stored pin is now [fingerprint],
     * so of two parallel first contacts only the first one's CA counts.
     */
    fun pinIfAbsent(fingerprint: String): Boolean = synchronized(lock) {
        val current = activeServerLocked() ?: return false
        current.pinnedCA?.let { return it.equals(fingerprint, ignoreCase = true) }
        upsertLocked(current.copy(pinnedCA = fingerprint), makeActive = true)
        true
    }

    /**
     * If another saved server already has the same pinned CA, fold [serverId] into it:
     * keep the old name and address order, move the new token over, append any new addresses,
     * remove the duplicate record, and make the existing server active.
     */
    fun mergeDuplicateByCA(serverId: String, fingerprint: String): String = synchronized(lock) {
        val list = readServersLocked().toMutableList()
        val newIdx = list.indexOfFirst { it.id == serverId }
        val existingIdx = list.indexOfFirst { it.id != serverId && it.pinnedCA.equals(fingerprint, ignoreCase = true) }
        if (newIdx < 0 || existingIdx < 0) return@synchronized serverId
        val newer = list[newIdx]
        val existing = list[existingIdx]
        val mergedAddrs = HubAddresses.mergeAddresses(existing.addresses, newer.addresses, first = false)
        list[existingIdx] = existing.copy(addresses = mergedAddrs)
        val newTok = (tokens.readResult(newer.id) as? TokenReadResult.Found)?.token?.ifEmpty { null }
        if (newTok != null) {
            tokens.save(existing.id, newTok)
        }
        tokens.clear(newer.id)
        list.removeAll { it.id == newer.id }
        saveServersLocked(list)
        store.putString(KEY_ACTIVE_ID, existing.id)
        existing.id
    }

    private fun migrateTokenVerifiedLocked(serverId: String, legacyToken: String?): Boolean {
        if (legacyToken == null) return true
        when (tokens.readResult(serverId)) {
            is TokenReadResult.Found -> return true // already moved, or a newer one saved since
            is TokenReadResult.Error -> return false
            is TokenReadResult.NotFound -> Unit
        }
        if (!tokens.save(serverId, legacyToken)) {
            return false
        }
        val readBack = tokens.readResult(serverId)
        return readBack is TokenReadResult.Found && readBack.token == legacyToken
    }
}

object ServerStore {
    private const val PREFS_SERVERS = "spoolbook_servers"
    private const val PREFS_LEGACY_ADDR = "spoolbook_hub_addresses"
    private const val PREFS_LEGACY_TRUST = "spoolbook_hub_trust"

    @Volatile
    private var engine: ServerStoreEngine? = null

    fun isInitialized(): Boolean = engine != null

    fun init(context: Context) {
        val app = context.applicationContext
        val serverPrefs = PrefsKeyValueStore(app.getSharedPreferences(PREFS_SERVERS, Context.MODE_PRIVATE))
        val legacyAddr = PrefsKeyValueStore(app.getSharedPreferences(PREFS_LEGACY_ADDR, Context.MODE_PRIVATE))
        val legacyTrust = PrefsKeyValueStore(app.getSharedPreferences(PREFS_LEGACY_TRUST, Context.MODE_PRIVATE))
        engine = ServerStoreEngine(
            store = serverPrefs,
            legacyAddrStore = legacyAddr,
            legacyTrustStore = legacyTrust,
            tokens = TokenStore,
        )
        migrateIfNeeded()
    }

    fun migrateIfNeeded() {
        engine?.migrateIfNeeded()
    }

    val activeServerId: String?
        get() = engine?.activeServerId

    val migratingServerId: String?
        get() = engine?.migratingServerId

    /** Keeps a key only for a server that's still saved. */
    fun saveToken(serverId: String, token: String): Boolean =
        engine?.saveToken(serverId, token) ?: false

    fun mergeDuplicateByCA(serverId: String, fingerprint: String): String =
        engine?.mergeDuplicateByCA(serverId, fingerprint) ?: serverId

    fun activeServer(): ServerRecord? = engine?.activeServer()

    fun server(id: String): ServerRecord? = engine?.server(id)

    fun servers(): List<ServerRecord> = engine?.servers() ?: emptyList()

    fun beginNewServer(origin: String, alt: List<String> = emptyList()): ServerRecord? =
        engine?.beginNewServer(origin, alt)

    fun switchServer(id: String): ServerRecord? = engine?.switchServer(id)

    fun renameServer(id: String, name: String): ServerRecord? = engine?.renameServer(id, name)

    fun updateActive(transform: (ServerRecord) -> ServerRecord): ServerRecord? =
        engine?.updateActive(transform)

    fun updateServer(id: String, transform: (ServerRecord) -> ServerRecord): ServerRecord? =
        engine?.updateServer(id, transform)

    fun removeServer(id: String) {
        engine?.removeServer(id)
    }

    fun removeActiveServer() {
        val id = activeServerId ?: return
        engine?.removeServer(id)
    }

    fun displayName(server: ServerRecord?): String {
        if (server == null) return "SpoolBook Hub"
        val trimmed = server.name.trim()
        if (trimmed.isNotEmpty()) return trimmed
        val first = server.addresses.firstOrNull()
        if (!first.isNullOrBlank()) return ConnectionModel.displayAddress(first)
        return "SpoolBook Hub"
    }

    fun pinActiveIfAbsent(fingerprint: String): Boolean = engine?.pinIfAbsent(fingerprint) ?: false

    fun pinServerIfAbsent(serverId: String, fingerprint: String): Boolean {
        var ok = false
        engine?.updateServer(serverId) { rec ->
            val existing = rec.pinnedCA
            if (existing != null) {
                ok = existing.equals(fingerprint, ignoreCase = true)
                rec
            } else {
                ok = true
                rec.copy(pinnedCA = fingerprint)
            }
        }
        return ok
    }

    fun setActivePinnedCA(fingerprint: String?) {
        engine?.updateActive { it.copy(pinnedCA = fingerprint) }
    }

    fun setPinnedCA(serverId: String, fingerprint: String?) {
        engine?.updateServer(serverId) { it.copy(pinnedCA = fingerprint) }
    }

    fun activePinnedCA(): String? = engine?.activeServer()?.pinnedCA

    fun setActiveNameIfBlank(name: String?) {
        val trimmed = name?.trim().orEmpty()
        if (trimmed.isEmpty()) return
        engine?.updateActive { if (it.name.isBlank()) it.copy(name = trimmed) else it }
    }

    fun setNameIfBlank(serverId: String, name: String?) {
        val trimmed = name?.trim().orEmpty()
        if (trimmed.isEmpty()) return
        engine?.updateServer(serverId) { if (it.name.isBlank()) it.copy(name = trimmed) else it }
    }
}

object HubAddresses {
    fun init(context: Context) {
        ServerStore.init(context)
    }

    var hubOrigin: String
        get() = ServerStore.activeServer()?.addresses?.firstOrNull() ?: ""
        set(value) {
            val normalized = normalizeOrigin(value)
            if (normalized == null) {
                if (value.isEmpty()) ServerStore.removeActiveServer()
                return
            }
            val current = ServerStore.activeServer()
            if (current == null) {
                ServerStore.beginNewServer(normalized)
            } else {
                add(listOf(normalized), first = true)
            }
        }

    internal const val MAX_ADDRESSES = 12

    /** Learned addresses stop here, so there's always room to type a few. */
    internal const val MAX_LEARNED = 9

    data class ParsedPairLink(
        val url: String,
        val alt: List<String>,
        val caPrefix: String?,
    )

    val all: List<String>
        get() = ServerStore.activeServer()?.addresses ?: emptyList()

    val removed: List<String>
        get() = ServerStore.activeServer()?.removedAddresses ?: emptyList()

    fun add(items: List<String>, first: Boolean = false) {
        val current = ServerStore.activeServer() ?: return
        val merged = mergeAddresses(existing = current.addresses, items = items, first = first)
        ServerStore.updateActive { it.copy(addresses = merged) }
    }

    /**
     * Appends addresses learned from `/api/hub` to the end of the active server's list.
     * Never changes the user's manual order and never brings back removed addresses.
     */
    fun addLearned(items: List<String>, serverId: String? = null) {
        val targetId = serverId ?: ServerStore.activeServerId ?: return
        val current = ServerStore.server(targetId) ?: return
        val merged = mergeLearnedAddresses(
            existing = current.addresses,
            removed = current.removedAddresses,
            learned = items,
        )
        if (merged != current.addresses) {
            ServerStore.updateServer(targetId) { it.copy(addresses = merged) }
        }
    }

    /**
     * Validates and adds a user-typed address to the end of the active server's list.
     * Un-removes the address if the user had previously removed it.
     */
    fun addManual(raw: String): Result<String> {
        val validated = ConnectionModel.validateUserAddress(raw)
        val normalized = validated.getOrElse { return Result.failure(it) }
        val current = ServerStore.activeServer()
            ?: return Result.failure(IllegalStateException("Pair with a Hub first."))
        if (current.addresses.size >= MAX_ADDRESSES && normalized !in current.addresses) {
            return Result.failure(IllegalStateException("The list is full. Remove an address first."))
        }
        val (nextAddresses, nextRemoved) = addManualAddress(
            existing = current.addresses,
            removed = current.removedAddresses,
            origin = normalized,
        )
        ServerStore.updateActive { it.copy(addresses = nextAddresses, removedAddresses = nextRemoved) }
        return Result.success(normalized)
    }

    /** Removes an address from the active server and remembers it so `/api/hub` won't re-add it. */
    fun remove(origin: String) {
        val current = ServerStore.activeServer() ?: return
        val (nextAddresses, nextRemoved) = removeAddress(
            existing = current.addresses,
            removed = current.removedAddresses,
            origin = origin,
        )
        ServerStore.updateActive { it.copy(addresses = nextAddresses, removedAddresses = nextRemoved) }
    }

    /** Saves the user's exact preferred address order for the active server. */
    fun reorder(newOrder: List<String>) {
        val normalized = newOrder.mapNotNull { normalizeOrigin(it) }.distinct()
        if (normalized.isEmpty()) return
        ServerStore.updateActive { it.copy(addresses = normalized) }
    }

    fun move(fromIndex: Int, toIndex: Int) {
        val current = ServerStore.activeServer() ?: return
        val next = reorderAddresses(current.addresses, fromIndex, toIndex)
        if (next != current.addresses) {
            ServerStore.updateActive { it.copy(addresses = next) }
        }
    }

    fun clear() {
        ServerStore.removeActiveServer()
    }

    fun next(afterFailing: String, tried: Set<String>): String? =
        nextAddress(all, afterFailing, tried)

    /** Returns the normalized set of paired Hub HTTPS origins for WebView script/bridge allowlisting. */
    fun allowedOrigins(extraUrl: String? = null): Set<String> =
        collectAllowedOrigins(all, hubOrigin, extraUrl)

    /** Returns the normalized set of paired HTTPS origins for a specific server. */
    fun allowedOrigins(serverId: String, extraUrl: String? = null): Set<String> {
        val rec = ServerStore.server(serverId) ?: return emptySet()
        return collectAllowedOrigins(rec.addresses, rec.addresses.firstOrNull().orEmpty(), extraUrl)
    }

    /** Pure helpers (unit-testable without Android Context). */
    internal fun collectAllowedOrigins(
        saved: List<String>,
        primaryOrigin: String,
        extraUrl: String? = null,
    ): Set<String> {
        val out = LinkedHashSet<String>()
        for (candidate in saved + listOfNotNull(primaryOrigin.ifBlank { null }, extraUrl)) {
            normalizeHttpsOrigin(candidate)?.let { out.add(it) }
        }
        return out
    }

    internal fun mergeAddresses(existing: List<String>, items: List<String>, first: Boolean): List<String> {
        val normalized = items.mapNotNull { normalizeOrigin(it) }
        val combined = if (first) normalized + existing else existing + normalized
        val seen = LinkedHashSet<String>()
        return combined.filter { seen.add(it) }.take(MAX_ADDRESSES)
    }

    /** Appends learned addresses to the end, skipping any in [removed] and never reordering [existing]. */
    internal fun mergeLearnedAddresses(
        existing: List<String>,
        removed: List<String>,
        learned: List<String>,
    ): List<String> {
        val removedSet = removed.mapNotNull { normalizeOrigin(it) }.toSet()
        val seen = LinkedHashSet<String>()
        val out = mutableListOf<String>()
        for (addr in existing) {
            val norm = normalizeOrigin(addr) ?: continue
            if (seen.add(norm)) out.add(norm)
        }
        for (addr in learned) {
            val norm = normalizeOrigin(addr) ?: continue
            if (norm in removedSet || out.size >= MAX_LEARNED) continue
            if (seen.add(norm)) out.add(norm)
        }
        return out
    }

    /** Appends a manually added address and clears it from [removed]. */
    internal fun addManualAddress(
        existing: List<String>,
        removed: List<String>,
        origin: String,
    ): Pair<List<String>, List<String>> {
        val norm = normalizeOrigin(origin) ?: return existing to removed
        val nextRemoved = removed.filter { normalizeOrigin(it) != norm }
        val nextAddresses = if (existing.any { normalizeOrigin(it) == norm }) {
            existing
        } else {
            (existing + norm).take(MAX_ADDRESSES)
        }
        return nextAddresses to nextRemoved
    }

    /** Removes an address and adds it to [removed]. Refuses to remove the last remaining address. */
    internal fun removeAddress(
        existing: List<String>,
        removed: List<String>,
        origin: String,
    ): Pair<List<String>, List<String>> {
        if (existing.size <= 1) return existing to removed
        val norm = normalizeOrigin(origin) ?: return existing to removed
        val nextAddresses = existing.filter { normalizeOrigin(it) != norm }
        if (nextAddresses.size == existing.size) return existing to removed
        val nextRemoved = if (removed.any { normalizeOrigin(it) == norm }) removed else removed + norm
        return nextAddresses to nextRemoved
    }

    internal fun reorderAddresses(existing: List<String>, fromIndex: Int, toIndex: Int): List<String> {
        if (fromIndex !in existing.indices || toIndex !in existing.indices || fromIndex == toIndex) {
            return existing
        }
        val list = existing.toMutableList()
        val item = list.removeAt(fromIndex)
        list.add(toIndex, item)
        return list
    }

    internal fun normalizeOrigin(item: String): String? {
        val trimmed = item.trim()
        if (trimmed.isEmpty()) return null
        val scheme = "https" + "://"
        val withScheme = if (trimmed.startsWith(scheme, ignoreCase = true)) trimmed else "$scheme$trimmed"
        return normalizeHttpsOrigin(withScheme)
    }

    /** Strictly parses an `https://` URL/origin into canonical `https://host[:port]` (omitting default :443). */
    internal fun normalizeHttpsOrigin(url: String?): String? {
        val trimmed = url?.trim() ?: return null
        val scheme = "https" + "://"
        if (trimmed.isEmpty() || !trimmed.startsWith(scheme, ignoreCase = true)) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true)) return null
        if (!uri.rawUserInfo.isNullOrEmpty()) return null
        val rawHost = uri.host?.lowercase() ?: return null
        val bareHost = rawHost.removePrefix("[").removeSuffix("]")
        if (bareHost.isEmpty() || bareHost.contains("*")) return null
        if (ConnectionModel.isLoopbackOrUnspecifiedHost(bareHost)) return null
        val formattedHost = if (bareHost.contains(":")) "[$bareHost]" else bareHost
        val port = if (uri.port > 0 && uri.port != 443) ":${uri.port}" else ""
        return "$scheme$formattedHost$port"
    }

    internal fun origin(ofUrl: String): String =
        normalizeHttpsOrigin(ofUrl) ?: ""

    internal fun nextAddress(candidates: List<String>, failingUrl: String, tried: Set<String>): String? {
        val failingUri = runCatching { URI(failingUrl) }.getOrNull() ?: return null
        for (base in candidates) {
            if (base in tried) continue
            val b = runCatching { URI(base) }.getOrNull() ?: continue
            val host = b.host ?: continue
            if (host == failingUri.host && b.port == failingUri.port) continue
            return rebase(failingUrl, base)
        }
        return null
    }

    /** Same path, query and fragment at another of the Hub's addresses. */
    internal fun rebase(url: String, ontoBase: String): String {
        val u = runCatching { URI(url) }.getOrNull() ?: return url
        val b = runCatching { URI(ontoBase) }.getOrNull() ?: return url
        return runCatching {
            URI(
                b.scheme ?: "https",
                u.userInfo,
                b.host,
                b.port,
                u.path,
                u.query,
                u.fragment,
            ).toString()
        }.getOrDefault(url)
    }

    /**
     * Validates a SpoolBook pairing link (`https://<host>/pair#<code...>`) and extracts
     * `alt=` hosts and optional `ca=` SHA-256 prefix.
     */
    internal fun parsePairUrl(text: String): ParsedPairLink? {
        val trimmed = text.trim()
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.host.isNullOrEmpty() || uri.path != "/pair") return null
        if (!uri.rawUserInfo.isNullOrEmpty()) return null
        if (ConnectionModel.isLoopbackOrUnspecifiedHost(uri.host)) return null
        val fragment = uri.rawFragment ?: return null
        if (fragment.isEmpty()) return null
        val parts = fragment.split("&")
        if (parts.firstOrNull().isNullOrBlank()) return null
        val alt = parts
            .firstOrNull { it.startsWith("alt=") }
            ?.removePrefix("alt=")
            ?.split(",")
            ?.filter { it.isNotBlank() }
            ?: emptyList()
        val rawCa = parts.firstOrNull { it.startsWith("ca=") }?.removePrefix("ca=")
        val caPrefix = if (rawCa != null) {
            val lower = rawCa.trim().lowercase()
            if (lower.length !in 16..64 || !lower.all { it in '0'..'9' || it in 'a'..'f' }) {
                return null
            }
            lower
        } else {
            null
        }
        return ParsedPairLink(url = trimmed, alt = alt, caPrefix = caPrefix)
    }
}

data class ProbeSummary(
    val winner: String?,
    val winnerInfo: AddressProbeState.Answered?,
    val results: List<AddressProbeResult>,
)

object HubProbe {
    private const val TAG = "SpoolBook.Net"

    /**
     * Probes saved addresses with a [primaryHeadStartMs] head start for the first (primary)
     * address so it wins when it works, then probes the remaining addresses in parallel.
     * Cancels in-flight calls immediately as soon as one address answers.
     *
     * Security: whenever a CA is pinned, [requirePinnedCA] is ALWAYS enforced (even if the
     * Android system trusts the presented certificate). Sends the Bearer token ONLY when a
     * pinned CA exists and is enforced.
     */
    suspend fun probeAll(
        bases: List<String>,
        token: String? = null,
        serverId: String? = null,
        pinnedOverride: String? = null,
        isPairing: Boolean = false,
        isOffline: Boolean = false,
        timeoutSeconds: Long = 4,
        primaryHeadStartMs: Long = ConnectionModel.PRIMARY_HEAD_START_MS,
        callbackDispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Main.immediate,
        onUpdate: (AddressProbeResult) -> Unit = {},
    ): ProbeSummary = withContext(Dispatchers.IO) {
        val targetId = serverId ?: ServerStore.activeServerId
        val pinned = pinnedOverride ?: targetId?.let { ServerStore.server(it)?.pinnedCA }
        val hasPin = !pinned.isNullOrBlank()
        val requirePinned = !isPairing && hasPin
        val sendToken = requirePinned && !token.isNullOrBlank()
        val client = HubTrust.okHttpClient(
            timeoutSeconds = timeoutSeconds,
            requirePinnedCA = requirePinned,
            serverId = targetId,
            pinnedOverride = pinned,
        )
        probeAllWithRunner(
            bases = bases,
            isOffline = isOffline,
            primaryHeadStartMs = primaryHeadStartMs,
            callbackDispatcher = callbackDispatcher,
            onUpdate = onUpdate,
        ) { base ->
            probeOne(
                client = client,
                base = base,
                token = if (sendToken) token else null,
                isPairing = isPairing,
                verifiedPinnedCA = requirePinned,
            )
        }
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    internal suspend fun probeAllWithRunner(
        bases: List<String>,
        isOffline: Boolean = false,
        primaryHeadStartMs: Long = ConnectionModel.PRIMARY_HEAD_START_MS,
        callbackDispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Main.immediate,
        onUpdate: (AddressProbeResult) -> Unit = {},
        probe: suspend (String) -> AddressProbeResult,
    ): ProbeSummary {
        if (bases.isEmpty()) {
            return ProbeSummary(winner = null, winnerInfo = null, results = emptyList())
        }
        val byAddress = LinkedHashMap<String, AddressProbeResult>()
        for (base in bases) {
            val initial = AddressProbeResult(base, AddressProbeState.Trying)
            byAddress[base] = initial
            withContext(callbackDispatcher) { onUpdate(initial) }
        }

        if (isOffline) {
            val offlineResults = bases.map { base ->
                AddressProbeResult(base, AddressProbeState.Offline, "No active network")
            }
            for (r in offlineResults) {
                byAddress[r.address] = r
                withContext(callbackDispatcher) { onUpdate(r) }
            }
            return ProbeSummary(winner = null, winnerInfo = null, results = offlineResults)
        }

        var winner: String? = null
        var winnerInfo: AddressProbeState.Answered? = null

        coroutineScope {
            val remaining = mutableListOf<kotlinx.coroutines.Deferred<AddressProbeResult>>()
            val primaryJob = async { probe(bases[0]) }
            remaining.add(primaryJob)

            if (bases.size > 1 && primaryHeadStartMs > 0L) {
                val primaryEarly: AddressProbeResult? = select {
                    primaryJob.onAwait { it }
                    onTimeout(primaryHeadStartMs) { null }
                }
                if (primaryEarly != null) {
                    remaining.remove(primaryJob)
                    byAddress[primaryEarly.address] = primaryEarly
                    withContext(callbackDispatcher) { onUpdate(primaryEarly) }
                    if (primaryEarly.state is AddressProbeState.Answered) {
                        winner = primaryEarly.address
                        winnerInfo = primaryEarly.state
                    }
                }
            }

            if (winner == null && bases.size > 1) {
                for (base in bases.drop(1)) {
                    remaining.add(async { probe(base) })
                }
            }

            while (remaining.isNotEmpty() && winner == null) {
                val (doneJob, res) = select<Pair<kotlinx.coroutines.Deferred<AddressProbeResult>, AddressProbeResult>> {
                    for (job in remaining) {
                        job.onAwait { value -> job to value }
                    }
                }
                remaining.remove(doneJob)
                byAddress[res.address] = res
                withContext(callbackDispatcher) { onUpdate(res) }
                if (res.state is AddressProbeState.Answered) {
                    winner = res.address
                    winnerInfo = res.state
                    remaining.forEach { it.cancel() }
                }
            }
        }

        return ProbeSummary(
            winner = winner,
            winnerInfo = winnerInfo,
            results = bases.mapNotNull { byAddress[it] },
        )
    }

    /**
     * Probes every address in parallel without cancelling on the first answer, so the
     * Addresses screen can show live status ("Answers now" or the failure reason) for all rows.
     */
    suspend fun probeStatuses(
        bases: List<String>,
        token: String? = null,
        serverId: String? = null,
        pinnedOverride: String? = null,
        isOffline: Boolean = false,
        timeoutSeconds: Long = 4,
        callbackDispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Main.immediate,
        onUpdate: (AddressProbeResult) -> Unit = {},
    ): List<AddressProbeResult> = withContext(Dispatchers.IO) {
        if (bases.isEmpty()) return@withContext emptyList()
        if (isOffline) {
            val offline = bases.map { AddressProbeResult(it, AddressProbeState.Offline, "No active network") }
            for (r in offline) withContext(callbackDispatcher) { onUpdate(r) }
            return@withContext offline
        }
        val targetId = serverId ?: ServerStore.activeServerId
        val pinned = pinnedOverride ?: targetId?.let { ServerStore.server(it)?.pinnedCA }
        val requirePinned = !pinned.isNullOrBlank()
        val sendToken = requirePinned && !token.isNullOrBlank()
        val client = HubTrust.okHttpClient(
            timeoutSeconds = timeoutSeconds,
            requirePinnedCA = requirePinned,
            serverId = targetId,
            pinnedOverride = pinned,
        )
        coroutineScope {
            bases.map { base ->
                async {
                    val res = probeOne(
                        client = client,
                        base = base,
                        token = if (sendToken) token else null,
                        isPairing = false,
                        verifiedPinnedCA = requirePinned,
                    )
                    withContext(callbackDispatcher) { onUpdate(res) }
                    res
                }
            }.awaitAll()
        }
    }

    /** With the pinned CA required: true when the Hub itself replied, whatever its reply was. */
    internal fun reachedPinnedHub(state: AddressProbeState): Boolean =
        state is AddressProbeState.Answered || state is AddressProbeState.Removed || state is AddressProbeState.HttpError

    /**
     * Probes a single user-entered address requiring the pinned CA. Used before saving a new
     * address in the Addresses screen.
     */
    suspend fun probeSingle(
        base: String,
        token: String? = null,
        serverId: String? = null,
        pinnedOverride: String? = null,
        timeoutSeconds: Long = 4,
    ): AddressProbeResult = withContext(Dispatchers.IO) {
        val targetId = serverId ?: ServerStore.activeServerId
        val pinned = pinnedOverride ?: targetId?.let { ServerStore.server(it)?.pinnedCA }
        if (pinned.isNullOrBlank()) {
            return@withContext AddressProbeResult(
                address = base,
                state = AddressProbeState.CertMismatch("Pair with a Hub first."),
                detail = "No pinned Hub CA",
            )
        }
        val sendToken = !token.isNullOrBlank()
        val client = HubTrust.okHttpClient(
            timeoutSeconds = timeoutSeconds,
            requirePinnedCA = true,
            serverId = targetId,
            pinnedOverride = pinned,
        )
        probeOne(
            client = client,
            base = base,
            token = if (sendToken) token else null,
            isPairing = false,
            verifiedPinnedCA = true,
        )
    }

    /** Quiet single-address check used while a page is open in the foreground. */
    suspend fun ping(
        base: String,
        serverId: String? = null,
        pinnedOverride: String? = null,
        timeoutSeconds: Long = 4,
    ): Boolean = withContext(Dispatchers.IO) {
        val targetId = serverId ?: ServerStore.activeServerId
        val pinned = pinnedOverride ?: targetId?.let { ServerStore.server(it)?.pinnedCA }
        val requirePinned = !pinned.isNullOrBlank()
        val client = HubTrust.okHttpClient(
            timeoutSeconds = timeoutSeconds,
            requirePinnedCA = requirePinned,
            serverId = targetId,
            pinnedOverride = pinned,
        )
        val res = probeOne(client, base, token = null, isPairing = false, verifiedPinnedCA = requirePinned)
        res.state is AddressProbeState.Answered
    }

    /** Convenience wrapper for callers that only need the winning address. */
    suspend fun fastest(bases: List<String>, timeoutSeconds: Long = 4): String? =
        probeAll(bases, timeoutSeconds = timeoutSeconds).winner

    private suspend fun probeOne(
        client: okhttp3.OkHttpClient,
        base: String,
        token: String?,
        isPairing: Boolean,
        verifiedPinnedCA: Boolean,
    ): AddressProbeResult {
        val reqBuilder = runCatching { Request.Builder().url("$base/api/hub").get() }.getOrNull()
            ?: return AddressProbeResult(base, AddressProbeState.Other("Invalid address"), "Invalid URL: $base")
        if (!token.isNullOrBlank()) {
            reqBuilder.header("Authorization", "Bearer $token")
        }
        return try {
            executeCancellable(client.newCall(reqBuilder.build())).use { resp ->
                if (resp.code == 200) {
                    val bodyStr = runCatching { resp.body?.string() }.getOrNull().orEmpty()
                    val json = runCatching { JSONObject(bodyStr) }.getOrNull()
                    val name = json?.optString("name", "")?.ifBlank { null }
                    val paired = json?.optBoolean("paired", true) ?: true
                    val urls = json?.optJSONArray("urls")?.let { arr ->
                        List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
                    } ?: emptyList()

                    Log.i(TAG, "probe $base: answered (paired=$paired)")
                    // Only honor phoneRemoved from an address verified against the pinned CA.
                    if (!isPairing && verifiedPinnedCA && !token.isNullOrBlank() && !paired) {
                        AddressProbeResult(
                            address = base,
                            state = AddressProbeState.Removed,
                            detail = "HTTP 200 /api/hub · paired=false (this phone was removed)",
                        )
                    } else {
                        AddressProbeResult(
                            address = base,
                            state = AddressProbeState.Answered(name = name, urls = urls, paired = paired),
                            detail = "HTTP 200 OK",
                        )
                    }
                } else {
                    Log.i(TAG, "probe $base: status ${resp.code}")
                    AddressProbeResult(
                        address = base,
                        state = AddressProbeState.HttpError(resp.code),
                        detail = "HTTP ${resp.code}",
                    )
                }
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            val detail = "${e.javaClass.simpleName}: ${e.message ?: "error"}"
            Log.i(TAG, "probe $base: $detail")
            val state = classifyException(e)
            AddressProbeResult(address = base, state = state, detail = detail)
        }
    }

    private suspend fun executeCancellable(call: Call): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isActive) {
                    cont.resume(response)
                } else {
                    response.close()
                }
            }
        })
    }

    internal fun classifyException(e: Throwable): AddressProbeState {
        // Walk the cause chain first for an explicit HubTrust certificate refusal.
        var cur: Throwable? = e
        while (cur != null) {
            if (cur is HubCertificateRefusedException) {
                return AddressProbeState.CertMismatch(cur.detail)
            }
            cur = cur.cause?.takeIf { it !== cur }
        }
        return when (e) {
            is UnknownHostException -> AddressProbeState.DnsNotFound
            is SocketTimeoutException -> AddressProbeState.TimedOut
            is ConnectException, is NoRouteToHostException -> AddressProbeState.Refused
            else -> {
                val cause = e.cause
                if (cause != null && cause !== e) classifyException(cause)
                else AddressProbeState.Other(e.message ?: e.javaClass.simpleName)
            }
        }
    }
}
