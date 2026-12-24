package app.spoolbook.phone

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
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

    /** Active server's pairing token; falls back to legacy token if migration hasn't completed yet. */
    fun read(): String? {
        val id = ServerStore.activeServerId
        if (id != null) {
            when (val res = readResult(id)) {
                is TokenReadResult.Found -> return res.token
                is TokenReadResult.NotFound -> return readLegacy()
                is TokenReadResult.Error -> return readLegacy()
            }
        }
        return readLegacy()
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

    fun readActiveToken(): String? = synchronized(lock) {
        val id = store.getString(KEY_ACTIVE_ID)?.ifBlank { null }
        if (id != null) {
            when (val res = tokens.readResult(id)) {
                is TokenReadResult.Found -> return res.token
                is TokenReadResult.NotFound, is TokenReadResult.Error -> return tokens.readLegacy()
            }
        }
        tokens.readLegacy()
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

    fun removeServer(id: String) = synchronized(lock) {
        tokens.clear(id)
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

        // If reading the legacy token failed (keychain/keystore unavailable), keep ALL old keys.
        if (legacyTokenResult is TokenReadResult.Error) {
            return@synchronized
        }
        val legacyToken = (legacyTokenResult as? TokenReadResult.Found)?.token?.ifEmpty { null }

        val hasLegacy = legacyOrigin.isNotEmpty() || legacyAddresses.isNotEmpty() || legacyCa != null || legacyToken != null
        if (!hasLegacy) {
            store.remove(KEY_MIGRATING_ID)
            return@synchronized
        }

        val existing = readServersLocked()
        val targetId: String

        if (existing.isEmpty()) {
            val addresses = HubAddresses.mergeAddresses(
                existing = emptyList(),
                items = buildList {
                    if (legacyOrigin.isNotEmpty()) add(legacyOrigin)
                    addAll(legacyAddresses)
                },
                first = true,
            )
            if (addresses.isEmpty() && legacyCa == null && legacyToken == null) {
                store.remove(KEY_MIGRATING_ID)
                return@synchronized
            }
            targetId = store.getString(KEY_MIGRATING_ID)?.ifBlank { null } ?: idGenerator().also {
                store.putString(KEY_MIGRATING_ID, it)
            }
            if (!migrateTokenVerifiedLocked(targetId, legacyToken)) {
                // Keep all legacy keys untouched and retry next start.
                return@synchronized
            }
            val record = ServerRecord(
                id = targetId,
                name = "",
                addresses = addresses,
                pinnedCA = legacyCa,
                removedAddresses = emptyList(),
            )
            saveServersLocked(listOf(record))
            store.putString(KEY_ACTIVE_ID, targetId)
        } else {
            val target = activeServerLocked() ?: existing.first()
            targetId = target.id
            if (store.getString(KEY_ACTIVE_ID).isNullOrBlank()) {
                store.putString(KEY_ACTIVE_ID, targetId)
            }
            if (!migrateTokenVerifiedLocked(targetId, legacyToken)) {
                return@synchronized
            }
            var patched = target
            var changed = false
            if (patched.pinnedCA == null && legacyCa != null) {
                patched = patched.copy(pinnedCA = legacyCa)
                changed = true
            }
            if (patched.addresses.isEmpty() && (legacyOrigin.isNotEmpty() || legacyAddresses.isNotEmpty())) {
                val merged = HubAddresses.mergeAddresses(
                    existing = emptyList(),
                    items = buildList {
                        if (legacyOrigin.isNotEmpty()) add(legacyOrigin)
                        addAll(legacyAddresses)
                    },
                    first = true,
                )
                patched = patched.copy(addresses = merged)
                changed = true
            }
            if (changed) {
                upsertLocked(patched, makeActive = true)
            }
        }

        // Only delete legacy keys after both the server record and verified token are persisted.
        legacyAddrStore.remove(LEGACY_KEY_ORIGIN)
        legacyAddrStore.remove(LEGACY_KEY_LIST)
        legacyTrustStore.remove(LEGACY_KEY_CA_PIN)
        tokens.clearLegacy()
        store.remove(KEY_MIGRATING_ID)
    }

    private fun migrateTokenVerifiedLocked(serverId: String, legacyToken: String?): Boolean {
        if (legacyToken == null) return true
        val existingNew = tokens.readResult(serverId)
        if (existingNew is TokenReadResult.Found && existingNew.token == legacyToken) {
            return true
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

    fun activeServer(): ServerRecord? = engine?.activeServer()

    fun servers(): List<ServerRecord> = engine?.servers() ?: emptyList()

    fun beginNewServer(origin: String, alt: List<String> = emptyList()): ServerRecord? =
        engine?.beginNewServer(origin, alt)

    fun updateActive(transform: (ServerRecord) -> ServerRecord): ServerRecord? =
        engine?.updateActive(transform)

    fun removeActiveServer() {
        val id = activeServerId ?: return
        engine?.removeServer(id)
    }

    fun setActivePinnedCA(fingerprint: String?) {
        engine?.updateActive { it.copy(pinnedCA = fingerprint) }
    }

    fun activePinnedCA(): String? = engine?.activeServer()?.pinnedCA

    fun setActiveNameIfBlank(name: String?) {
        val trimmed = name?.trim().orEmpty()
        if (trimmed.isEmpty()) return
        engine?.updateActive { if (it.name.isBlank()) it.copy(name = trimmed) else it }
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

    val all: List<String>
        get() = ServerStore.activeServer()?.addresses ?: emptyList()

    fun add(items: List<String>, first: Boolean = false) {
        val current = ServerStore.activeServer() ?: return
        val merged = mergeAddresses(existing = current.addresses, items = items, first = first)
        ServerStore.updateActive { it.copy(addresses = merged) }
    }

    fun clear() {
        ServerStore.removeActiveServer()
    }

    fun next(afterFailing: String, tried: Set<String>): String? =
        nextAddress(all, afterFailing, tried)

    /** Returns the normalized set of paired Hub HTTPS origins for WebView script/bridge allowlisting. */
    fun allowedOrigins(extraUrl: String? = null): Set<String> =
        collectAllowedOrigins(all, hubOrigin, extraUrl)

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
        return combined.filter { seen.add(it) }.take(8)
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
        val host = uri.host?.lowercase() ?: return null
        if (host.isEmpty() || host == "localhost") return null
        val port = if (uri.port > 0 && uri.port != 443) ":${uri.port}" else ""
        return "$scheme$host$port"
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

    /** Validates a SpoolBook pairing link (`https://<host>/pair#<code...>`) and extracts `alt=` hosts. */
    internal fun parsePairUrl(text: String): Pair<String, List<String>>? {
        val trimmed = text.trim()
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.host.isNullOrEmpty() || uri.path != "/pair") return null
        val fragment = uri.rawFragment ?: return null
        if (fragment.isEmpty()) return null
        val alt = fragment.split("&")
            .firstOrNull { it.startsWith("alt=") }
            ?.removePrefix("alt=")
            ?.split(",")
            ?.filter { it.isNotBlank() }
            ?: emptyList()
        return trimmed to alt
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
     * Probes every address in parallel, emitting live per-address results via [onUpdate].
     * Cancels in-flight OkHttp calls immediately as soon as one address answers.
     *
     * Security: sends the Bearer token ONLY when a pinned CA exists and [requirePinnedCA]
     * is enforced by the TLS trust manager (even if the system trusts the cert).
     */
    suspend fun probeAll(
        bases: List<String>,
        token: String? = null,
        isPairing: Boolean = false,
        isOffline: Boolean = false,
        timeoutSeconds: Long = 4,
        callbackDispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.Main.immediate,
        onUpdate: (AddressProbeResult) -> Unit = {},
    ): ProbeSummary = withContext(Dispatchers.IO) {
        if (bases.isEmpty()) {
            return@withContext ProbeSummary(winner = null, winnerInfo = null, results = emptyList())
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
            return@withContext ProbeSummary(winner = null, winnerInfo = null, results = offlineResults)
        }

        val sendToken = !isPairing && !token.isNullOrBlank() && HubTrust.hasPinnedCA()
        val client = HubTrust.okHttpClient(timeoutSeconds = timeoutSeconds, requirePinnedCA = sendToken)
        var winner: String? = null
        var winnerInfo: AddressProbeState.Answered? = null

        coroutineScope {
            val jobs = bases.map { base ->
                async {
                    probeOne(
                        client = client,
                        base = base,
                        token = if (sendToken) token else null,
                        isPairing = isPairing,
                        verifiedPinnedCA = sendToken,
                    )
                }
            }
            val remaining = jobs.toMutableList()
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

        ProbeSummary(
            winner = winner,
            winnerInfo = winnerInfo,
            results = bases.mapNotNull { byAddress[it] },
        )
    }

    /** Quiet single-address check used while a page is open in the foreground. */
    suspend fun ping(base: String, timeoutSeconds: Long = 4): Boolean = withContext(Dispatchers.IO) {
        val client = HubTrust.okHttpClient(timeoutSeconds = timeoutSeconds, requirePinnedCA = false)
        val res = probeOne(client, base, token = null, isPairing = false, verifiedPinnedCA = false)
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
