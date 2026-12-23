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
import kotlinx.coroutines.withContext
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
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
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException

/**
 * Mirrors ios/SpoolBook/HubStore.swift:
 * - [ServerRecord] & [ServerStore]: per-server storage (id, name, ordered addresses, pinned CA)
 *   with automatic, crash-safe migration from the legacy single-server keys.
 * - [TokenStore]: keeps each server's pairing token encrypted in Android Keystore under its id.
 * - [HubAddresses]: active server's ordered addresses & URL normalization helpers.
 * - [HubProbe]: probes all known addresses in parallel, reporting live per-address status.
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

/** Minimal key-value abstraction so [ServerStore] migration is unit-testable without Android Context. */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun remove(key: String)
}

/** Minimal token storage abstraction for per-server and legacy token migration. */
interface TokenBackend {
    fun read(serverId: String): String?
    fun save(serverId: String, token: String)
    fun clear(serverId: String)
    fun readLegacy(): String?
    fun clearLegacy()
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

    /** Active server's pairing token. */
    fun read(): String? {
        val id = ServerStore.activeServerId ?: return readLegacy()
        return read(id)
    }

    fun save(token: String) {
        val id = ServerStore.activeServerId ?: return
        save(id, token)
    }

    fun clear() {
        val id = ServerStore.activeServerId
        if (id != null) clear(id)
        clearLegacy()
    }

    override fun read(serverId: String): String? = readKey("$KEY_PREFIX$serverId")

    override fun save(serverId: String, token: String) = saveKey("$KEY_PREFIX$serverId", token)

    override fun clear(serverId: String) {
        if (::prefs.isInitialized) {
            prefs.edit().remove("$KEY_PREFIX$serverId").apply()
        }
    }

    override fun readLegacy(): String? = readKey(KEY_LEGACY_TOKEN)

    override fun clearLegacy() {
        if (::prefs.isInitialized) {
            prefs.edit().remove(KEY_LEGACY_TOKEN).apply()
        }
    }

    private fun readKey(key: String): String? {
        if (!::prefs.isInitialized) return null
        val stored = prefs.getString(key, null) ?: return null
        val parts = stored.split(":", limit = 2)
        if (parts.size != 2) return null
        return runCatching {
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val ct = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), Charsets.UTF_8)
        }.getOrNull()
    }

    private fun saveKey(key: String, token: String) {
        if (!::prefs.isInitialized) return
        runCatching {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
            val ct = Base64.encodeToString(cipher.doFinal(token.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
            prefs.edit().putString(key, "$iv:$ct").apply()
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
 * Per-server storage engine. Holds a list of [ServerRecord]s and an [activeServerId].
 * Migrates legacy single-server keys (`hubOrigin`, `hubAddresses`, `hubCAPin`, legacy token)
 * automatically and idempotently on first start so existing users never have to pair again.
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

    var activeServerId: String?
        get() = store.getString(KEY_ACTIVE_ID)?.ifBlank { null }
        set(value) {
            if (value.isNullOrBlank()) store.remove(KEY_ACTIVE_ID)
            else store.putString(KEY_ACTIVE_ID, value)
        }

    fun servers(): List<ServerRecord> {
        val raw = store.getString(KEY_SERVERS) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { ServerRecord.fromJson(arr.getJSONObject(it)) }
        }.getOrDefault(emptyList())
    }

    private fun saveServers(list: List<ServerRecord>) {
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        store.putString(KEY_SERVERS, arr.toString())
    }

    fun activeServer(): ServerRecord? {
        val list = servers()
        if (list.isEmpty()) return null
        val id = activeServerId
        return list.firstOrNull { it.id == id } ?: list.first()
    }

    fun upsert(record: ServerRecord, makeActive: Boolean = false) {
        val list = servers().toMutableList()
        val idx = list.indexOfFirst { it.id == record.id }
        if (idx >= 0) list[idx] = record else list.add(record)
        saveServers(list)
        if (makeActive || activeServerId == null) {
            activeServerId = record.id
        }
    }

    fun updateActive(transform: (ServerRecord) -> ServerRecord): ServerRecord? {
        val current = activeServer() ?: return null
        val updated = transform(current)
        upsert(updated, makeActive = true)
        return updated
    }

    fun removeServer(id: String) {
        tokens.clear(id)
        val remaining = servers().filter { it.id != id }
        saveServers(remaining)
        if (activeServerId == id) {
            activeServerId = remaining.firstOrNull()?.id
        }
    }

    fun beginNewServer(origin: String, alt: List<String> = emptyList()): ServerRecord {
        val addresses = HubAddresses.mergeAddresses(emptyList(), listOf(origin) + alt, first = true)
        val record = ServerRecord(
            id = idGenerator(),
            name = "",
            addresses = addresses,
            pinnedCA = null,
            removedAddresses = emptyList(),
        )
        upsert(record, makeActive = true)
        return record
    }

    /**
     * Moves legacy single-server state into [ServerRecord] + per-server token storage.
     * Safe to interrupt and re-run at any point: legacy keys are only removed after both
     * the new server record and its per-server token are persisted.
     */
    fun migrateIfNeeded() {
        val legacyOrigin = legacyAddrStore.getString(LEGACY_KEY_ORIGIN)?.trim().orEmpty()
        val legacyListRaw = legacyAddrStore.getString(LEGACY_KEY_LIST)
        val legacyAddresses = legacyListRaw?.let { raw ->
            runCatching {
                val arr = JSONArray(raw)
                List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
            }.getOrDefault(emptyList())
        } ?: emptyList()
        val legacyCa = legacyTrustStore.getString(LEGACY_KEY_CA_PIN)?.trim()?.ifEmpty { null }
        val legacyToken = tokens.readLegacy()?.ifEmpty { null }

        val hasLegacy = legacyOrigin.isNotEmpty() || legacyAddresses.isNotEmpty() || legacyCa != null || legacyToken != null
        if (!hasLegacy) {
            store.remove(KEY_MIGRATING_ID)
            return
        }

        val existing = servers()
        if (existing.isEmpty()) {
            val addresses = HubAddresses.mergeAddresses(
                existing = emptyList(),
                items = buildList {
                    if (legacyOrigin.isNotEmpty()) add(legacyOrigin)
                    addAll(legacyAddresses)
                },
                first = true,
            )
            if (addresses.isNotEmpty() || legacyCa != null || legacyToken != null) {
                val id = store.getString(KEY_MIGRATING_ID)?.ifBlank { null } ?: idGenerator().also {
                    store.putString(KEY_MIGRATING_ID, it)
                }
                // Step 1: Copy token under the new server id first.
                if (legacyToken != null && tokens.read(id) == null) {
                    tokens.save(id, legacyToken)
                }
                // Step 2: Persist the server record and mark it active.
                val record = ServerRecord(
                    id = id,
                    name = "",
                    addresses = addresses,
                    pinnedCA = legacyCa,
                    removedAddresses = emptyList(),
                )
                saveServers(listOf(record))
                activeServerId = id
            }
        } else {
            // Crash recovery: record was already persisted before legacy cleanup finished.
            val target = activeServer() ?: existing.first()
            if (activeServerId == null) {
                activeServerId = target.id
            }
            if (legacyToken != null && tokens.read(target.id) == null) {
                tokens.save(target.id, legacyToken)
            }
            if (target.pinnedCA == null && legacyCa != null) {
                upsert(target.copy(pinnedCA = legacyCa), makeActive = true)
            }
            if (target.addresses.isEmpty() && (legacyOrigin.isNotEmpty() || legacyAddresses.isNotEmpty())) {
                val merged = HubAddresses.mergeAddresses(
                    existing = emptyList(),
                    items = buildList {
                        if (legacyOrigin.isNotEmpty()) add(legacyOrigin)
                        addAll(legacyAddresses)
                    },
                    first = true,
                )
                upsert(target.copy(addresses = merged), makeActive = true)
            }
        }

        // Step 3: Clean up legacy keys only after the new record + token are safely persisted.
        legacyAddrStore.remove(LEGACY_KEY_ORIGIN)
        legacyAddrStore.remove(LEGACY_KEY_LIST)
        legacyTrustStore.remove(LEGACY_KEY_CA_PIN)
        tokens.clearLegacy()
        store.remove(KEY_MIGRATING_ID)
    }
}

object ServerStore {
    private const val PREFS_SERVERS = "spoolbook_servers"
    private const val PREFS_LEGACY_ADDR = "spoolbook_hub_addresses"
    private const val PREFS_LEGACY_TRUST = "spoolbook_hub_trust"

    private var engine: ServerStoreEngine? = null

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
     * Cancels remaining probes as soon as one address answers with a valid pairing
     * (or any HTTP 200 during an initial pairing flow).
     */
    suspend fun probeAll(
        bases: List<String>,
        token: String? = null,
        isPairing: Boolean = false,
        isOffline: Boolean = false,
        timeoutSeconds: Long = 4,
        onUpdate: (AddressProbeResult) -> Unit = {},
    ): ProbeSummary = withContext(Dispatchers.IO) {
        if (bases.isEmpty()) {
            return@withContext ProbeSummary(winner = null, winnerInfo = null, results = emptyList())
        }
        val byAddress = LinkedHashMap<String, AddressProbeResult>()
        for (base in bases) {
            val initial = AddressProbeResult(base, AddressProbeState.Trying)
            byAddress[base] = initial
            withContext(Dispatchers.Main) { onUpdate(initial) }
        }

        if (isOffline) {
            val offlineResults = bases.map { base ->
                AddressProbeResult(base, AddressProbeState.Offline, "No active network")
            }
            for (r in offlineResults) {
                byAddress[r.address] = r
                withContext(Dispatchers.Main) { onUpdate(r) }
            }
            return@withContext ProbeSummary(winner = null, winnerInfo = null, results = offlineResults)
        }

        val client = HubTrust.okHttpClient(timeoutSeconds = timeoutSeconds)
        var winner: String? = null
        var winnerInfo: AddressProbeState.Answered? = null

        coroutineScope {
            val jobs = bases.map { base ->
                async { probeOne(client, base, token = if (isPairing) null else token, isPairing = isPairing) }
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
                withContext(Dispatchers.Main) { onUpdate(res) }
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

    /** Convenience wrapper for callers that only need the winning address. */
    suspend fun fastest(bases: List<String>, timeoutSeconds: Long = 4): String? =
        probeAll(bases, timeoutSeconds = timeoutSeconds).winner

    private fun probeOne(
        client: okhttp3.OkHttpClient,
        base: String,
        token: String?,
        isPairing: Boolean,
    ): AddressProbeResult {
        val reqBuilder = runCatching { Request.Builder().url("$base/api/hub").get() }.getOrNull()
            ?: return AddressProbeResult(base, AddressProbeState.Other("Invalid address"), "Invalid URL: $base")
        if (!token.isNullOrBlank()) {
            reqBuilder.header("Authorization", "Bearer $token")
        }
        return try {
            client.newCall(reqBuilder.build()).execute().use { resp ->
                if (resp.code == 200) {
                    val bodyStr = runCatching { resp.body?.string() }.getOrNull().orEmpty()
                    val json = runCatching { JSONObject(bodyStr) }.getOrNull()
                    val name = json?.optString("name", "")?.ifBlank { null }
                    val paired = json?.optBoolean("paired", true) ?: true
                    val urls = json?.optJSONArray("urls")?.let { arr ->
                        List(arr.length()) { arr.optString(it) }.filter { it.isNotBlank() }
                    } ?: emptyList()

                    Log.i(TAG, "probe $base: answered (paired=$paired)")
                    if (!isPairing && !token.isNullOrBlank() && !paired) {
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
        } catch (e: Exception) {
            val detail = "${e.javaClass.simpleName}: ${e.message ?: "error"}"
            Log.i(TAG, "probe $base: $detail")
            val state = classifyException(e)
            AddressProbeResult(address = base, state = state, detail = detail)
        }
    }

    internal fun classifyException(e: Throwable): AddressProbeState = when (e) {
        is SSLHandshakeException, is SSLPeerUnverifiedException, is SSLException -> {
            val msg = e.message ?: HubTrust.lastDetail ?: "Certificate check failed"
            AddressProbeState.CertMismatch(msg)
        }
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
