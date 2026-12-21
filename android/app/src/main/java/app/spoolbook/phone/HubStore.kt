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
import java.net.URI
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Mirrors ios/SpoolBook/HubStore.swift:
 * - [TokenStore]: keeps the pairing token encrypted in Android Keystore.
 * - [HubAddresses]: remembers every address the Hub answers on, preferred first.
 * - [HubProbe]: races all known addresses in parallel and returns the first that answers.
 */
object TokenStore {
    private const val PREFS = "spoolbook_hub_token"
    private const val KEY_TOKEN = "token_enc"
    private const val KEY_ALIAS = "app.spoolbook.phone.hub.token"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    fun read(): String? {
        if (!::prefs.isInitialized) return null
        val stored = prefs.getString(KEY_TOKEN, null) ?: return null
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

    fun save(token: String) {
        if (!::prefs.isInitialized) return
        runCatching {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
            val ct = Base64.encodeToString(cipher.doFinal(token.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
            prefs.edit().putString(KEY_TOKEN, "$iv:$ct").apply()
        }
    }

    fun clear() {
        if (::prefs.isInitialized) {
            prefs.edit().remove(KEY_TOKEN).apply()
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

object HubAddresses {
    private const val PREFS = "spoolbook_hub_addresses"
    private const val KEY_LIST = "hubAddresses"
    private const val KEY_ORIGIN = "hubOrigin"

    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    var hubOrigin: String
        get() = if (::prefs.isInitialized) prefs.getString(KEY_ORIGIN, "") ?: "" else ""
        set(value) {
            if (::prefs.isInitialized) prefs.edit().putString(KEY_ORIGIN, value).apply()
        }

    val all: List<String>
        get() {
            if (!::prefs.isInitialized) return emptyList()
            val raw = prefs.getString(KEY_LIST, null) ?: return emptyList()
            return runCatching {
                val arr = JSONArray(raw)
                List(arr.length()) { arr.getString(it) }
            }.getOrDefault(emptyList())
        }

    fun add(items: List<String>, first: Boolean = false) {
        if (!::prefs.isInitialized) return
        val merged = mergeAddresses(existing = all, items = items, first = first)
        val arr = JSONArray()
        merged.forEach { arr.put(it) }
        prefs.edit().putString(KEY_LIST, arr.toString()).apply()
    }

    fun clear() {
        if (::prefs.isInitialized) {
            prefs.edit().remove(KEY_LIST).remove(KEY_ORIGIN).apply()
        }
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
        val withScheme = if (trimmed.startsWith("https://")) trimmed else "https://$trimmed"
        return normalizeHttpsOrigin(withScheme)
    }

    /** Strictly parses an `https://` URL/origin into canonical `https://host[:port]` (omitting default :443). */
    internal fun normalizeHttpsOrigin(url: String?): String? {
        val trimmed = url?.trim() ?: return null
        if (trimmed.isEmpty() || !trimmed.startsWith("https://", ignoreCase = true)) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true)) return null
        val host = uri.host?.lowercase() ?: return null
        if (host.isEmpty() || host == "localhost") return null
        val port = if (uri.port > 0 && uri.port != 443) ":${uri.port}" else ""
        return "https://$host$port"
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

object HubProbe {
    private const val TAG = "SpoolBook.Net"

    /** Races every known Hub address in parallel and returns the first that answers 200 on /api/hub. */
    suspend fun fastest(bases: List<String>, timeoutSeconds: Long = 4): String? = withContext(Dispatchers.IO) {
        if (bases.isEmpty()) return@withContext null
        val client = HubTrust.okHttpClient(timeoutSeconds = timeoutSeconds)
        coroutineScope {
            val jobs = bases.map { base ->
                async { if (answers(client, base)) base else null }
            }
            var winner: String? = null
            val remaining = jobs.toMutableList()
            while (remaining.isNotEmpty() && winner == null) {
                val result = select<Pair<kotlinx.coroutines.Deferred<String?>, String?>> {
                    for (job in remaining) {
                        job.onAwait { value -> job to value }
                    }
                }
                remaining.remove(result.first)
                if (result.second != null) {
                    winner = result.second
                    remaining.forEach { it.cancel() }
                }
            }
            winner
        }
    }

    private fun answers(client: okhttp3.OkHttpClient, base: String): Boolean {
        val req = runCatching { Request.Builder().url("$base/api/hub").get().build() }.getOrNull()
            ?: return false
        return try {
            client.newCall(req).execute().use { resp ->
                val ok = resp.code == 200
                Log.i(TAG, "probe $base: ${if (ok) "answered" else "status ${resp.code}"}")
                ok
            }
        } catch (e: Exception) {
            Log.i(TAG, "probe $base: ${e.javaClass.simpleName}: ${e.message}")
            false
        }
    }
}
