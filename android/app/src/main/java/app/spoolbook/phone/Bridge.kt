package app.spoolbook.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** What the phone read: barcodes and printed text lines in view. */
data class Reading(
    val codes: List<Pair<String, String>>,
    val lines: List<String>,
) {
    fun toJson(): JSONObject {
        val arr = JSONArray()
        for ((text, format) in codes) {
            arr.put(JSONObject().put("text", text).put("format", format))
        }
        val linesArr = JSONArray()
        for (line in lines) {
            linesArr.put(line)
        }
        return JSONObject().put("codes", arr).put("lines", linesArr)
    }
}

enum class ScanMode(val raw: String) {
    CODES("codes"),
    LABEL("label"),
    QR("qr");

    companion object {
        fun fromRaw(raw: String?, fallback: ScanMode): ScanMode =
            entries.firstOrNull { it.raw == raw } ?: fallback
    }
}

data class OneShotRequest(
    val id: String = UUID.randomUUID().toString(),
    val mode: ScanMode,
    val done: (Reading?) -> Unit,
)

data class SiteRequest(
    val id: String = UUID.randomUUID().toString(),
    val url: String,
    val name: String,
)

/**
 * Mirrors ios/SpoolBook/Bridge.swift.
 *
 * Connects the Hub's web app (`window.spoolbookNative`) to Android:
 * live scanner panel, one-shot scans, NFC read/write, haptics, network watcher,
 * and model-site download sheet.
 */
class Bridge(private val context: Context) {
    companion object {
        private const val TAG = "SpoolBook.Bridge"

        /**
         * Injected at document start on paired Hub origins only so `window.spoolbookNative`
         * matches app/src/native.ts. Communicates via `WebViewCompat.addWebMessageListener`.
         */
        fun script(token: String?): String {
            val t = if (token != null) JSONObject.quote(token) else "null"
            return """
            (() => {
              if (window !== window.top) return;
              if (window.spoolbookNative) return;
              const pending = new Map();
              let seq = 0;
              window.__spoolbookReply = (id, value, err) => {
                const p = pending.get(id);
                if (!p) return;
                pending.delete(id);
                if (err !== null && err !== undefined) p.reject(new Error(String(err)));
                else p.resolve(value);
              };
              const post = (cmd, args) => new Promise((resolve, reject) => {
                const id = String(++seq);
                pending.set(id, { resolve, reject });
                try {
                  const payload = Object.assign({ id, cmd }, args || {});
                  window._spoolbookAndroid.postMessage(JSON.stringify(payload));
                } catch (e) {
                  pending.delete(id);
                  reject(e);
                }
              });
              window.spoolbookNative = {
                version: 1,
                connectionButton: true,
                connectionButtonRoom: (room) => post("connectionButtonRoom", { room: room || null }),
                fullScreen: (on) => post("fullScreen", { on: !!on }),
                token: $t,
                platform: "android",
                startScanning: (mode) => post("startScanning", { mode: mode || "codes" }),
                stopScanning: () => post("stopScanning"),
                scanOnce: (mode) => post("scanOnce", { mode: mode || "label" }),
                readTag: () => post("readTag"),
                writeTag: (job) => post("writeTag", job || {}),
                haptic: (kind) => post("haptic", { kind: kind || "success" }),
                forget: () => post("forget"),
                reconnect: () => post("reconnect"),
                saveToken: (token) => post("saveToken", { token: String(token) }),
                addresses: (urls) => post("addresses", { urls: Array.from(urls || []).map(String) }),
                openAddresses: () => post("openAddresses"),
                openSettings: () => post("openSettings"),
                copy: (text) => post("copy", { text: String(text) }),
                open: (url) => post("open", { url: String(url) }),
                openSite: (url, name) => post("openSite", { url: String(url), name: String(name || "") }),
                shoppingOfflineSaveCopy: (json) => post("shoppingOfflineSaveCopy", { json: String(json) }),
                shoppingOfflineReadQueue: () => post("shoppingOfflineReadQueue"),
                shoppingOfflineConfirmEntry: (entryId) => post("shoppingOfflineConfirmEntry", { entryId: String(entryId) }),
              };
              window.dispatchEvent(new Event("spoolbook-native"));
            })();
            """.trimIndent()
        }

        /**
         * Validates that an incoming WebMessage originates from the main frame of a paired
         * Hub HTTPS origin. Rejects iframes, non-HTTPS schemes, `null` origins, and any
         * host/port not in [allowedOrigins].
         */
        fun isAllowedBridgeMessage(
            sourceOrigin: String?,
            isMainFrame: Boolean,
            allowedOrigins: Set<String>,
        ): Boolean {
            if (!isMainFrame) return false
            val normalizedSource = HubAddresses.normalizeHttpsOrigin(sourceOrigin) ?: return false
            val normalizedAllowed = allowedOrigins.mapNotNull { HubAddresses.normalizeHttpsOrigin(it) }.toSet()
            return normalizedSource in normalizedAllowed
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())

    data class ConnectionButtonRoom(val right: Float, val top: Float, val height: Float)

    var buttonRoom by mutableStateOf<ConnectionButtonRoom?>(null)
    var inFullScreen by mutableStateOf(false)
    var panel by mutableStateOf<ScanMode?>(null)
    var oneShot by mutableStateOf<OneShotRequest?>(null)
    var site by mutableStateOf<SiteRequest?>(null)
    var origin by mutableStateOf<String?>(null)
    var lastHeardAtMs by mutableStateOf<Long?>(null)
    var nfcPrompt by mutableStateOf<String?>(null)
    var isOffline by mutableStateOf(false)
    var networkChangeTick by mutableStateOf(0)

    var webView: WebView? = null
    var tagReader: TagReader? = null
    val shoppingOfflineStore: ShoppingOfflineStore by lazy { ShoppingOfflineStore.forContext(context) }

    var onForgot: (() -> Unit)? = null
    var onReconnect: (() -> Unit)? = null
    var onAddressesChanged: (() -> Unit)? = null
    var onOpenAddresses: (() -> Unit)? = null

    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var lastNetSig: String? = null
    private var pendingGo: Pair<String, String>? = null
    private var pageReady: Boolean = false

    fun checkOfflineNow(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val active = cm.activeNetwork ?: return true
        val caps = runCatching { cm.getNetworkCapabilities(active) }.getOrNull() ?: return true
        val hasTransport = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        return !hasTransport
    }

    fun openDeepLink(uri: Uri?) {
        if (uri == null || !uri.scheme.equals("spoolbook", ignoreCase = true)) return
        val host = uri.host?.lowercase() ?: return
        val id = uri.pathSegments.firstOrNull { it.isNotBlank() } ?: return
        if (host == "printer") {
            mainHandler.post {
                if (pageReady && webView != null) {
                    emit("spoolbook-go", JSONObject().put("page", "monitor").put("focus", id))
                } else {
                    pendingGo = "monitor" to id
                }
            }
        }
    }

    fun flushPendingGo() {
        mainHandler.post {
            pageReady = true
            val target = pendingGo ?: return@post
            pendingGo = null
            emit("spoolbook-go", JSONObject().put("page", target.first).put("focus", target.second))
        }
    }

    fun scanOnce(mode: ScanMode, done: (Reading?) -> Unit) {
        mainHandler.post {
            oneShot = OneShotRequest(mode = mode, done = done)
        }
    }

    fun send(reading: Reading, kind: String) {
        val detail = reading.toJson().put("kind", kind)
        emit("spoolbook-scan", detail)
    }

    fun emit(eventName: String, detail: Any?) {
        mainHandler.post {
            val web = webView ?: return@post
            val json = when (detail) {
                null -> "null"
                is JSONObject -> detail.toString()
                is JSONArray -> detail.toString()
                is String -> JSONObject.quote(detail)
                else -> detail.toString()
            }
            val js = "window.dispatchEvent(new CustomEvent(${JSONObject.quote(eventName)}, { detail: $json }))"
            web.evaluateJavascript(js, null)
        }
    }

    fun stopPanel() {
        mainHandler.post {
            if (panel == null) return@post
            panel = null
            emit("spoolbook-scan-stop", null)
        }
    }

    fun watchNetwork() {
        if (networkCallback != null) return
        isOffline = checkOfflineNow()
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = notifyChange(cm, network)
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = notifyChange(cm, network)
            override fun onLost(network: Network) = notifyChange(cm, null)
        }
        runCatching {
            cm.registerDefaultNetworkCallback(cb)
            networkCallback = cb
        }
    }

    fun stopWatchingNetwork() {
        val cb = networkCallback ?: return
        networkCallback = null
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        runCatching { cm.unregisterNetworkCallback(cb) }
    }

    private fun notifyChange(cm: ConnectivityManager, network: Network?) {
        val caps = network?.let { runCatching { cm.getNetworkCapabilities(it) }.getOrNull() }
        val hasTransport = caps != null && (
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            )
        val sig = buildString {
            append(network != null)
            append("|")
            if (caps != null) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) append("wifi,")
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) append("cell,")
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) append("vpn,")
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) append("eth,")
            }
        }
        mainHandler.post {
            isOffline = !hasTransport
            val prev = lastNetSig
            lastNetSig = sig
            if (prev != null && prev != sig) {
                Log.i(TAG, "network changed: $sig")
                networkChangeTick++
                emit("spoolbook-network", JSONObject().put("reason", "network"))
            }
        }
    }

    fun forgetServer(serverId: String) {
        mainHandler.post {
            HubTrust.forget(serverId)
            TokenStore.clear(serverId)
            ServerStore.removeServer(serverId)
            HubWebStorage.clear(serverId)
            shoppingOfflineStore.removeServer(serverId)
            webView?.clearCache(true)
            panel = null
            site = null
            origin = null
            lastHeardAtMs = null
            buttonRoom = null
            inFullScreen = false
            onForgot?.invoke()
        }
    }

    fun forget() {
        val activeId = ServerStore.activeServerId
        if (activeId != null) {
            forgetServer(activeId)
            return
        }
        mainHandler.post {
            HubTrust.forgetAll()
            TokenStore.clear()
            HubAddresses.clear()
            CookieManager.getInstance().removeAllCookies(null)
            CookieManager.getInstance().flush()
            WebStorage.getInstance().deleteAllData()
            shoppingOfflineStore.resetAll()
            webView?.clearCache(true)
            panel = null
            site = null
            origin = null
            lastHeardAtMs = null
            buttonRoom = null
            inFullScreen = false
            onForgot?.invoke()
        }
    }

    fun haptic(kind: String) {
        val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (vibrator == null || !vibrator.hasVibrator()) return
        val effect = when (kind) {
            "error" -> VibrationEffect.createWaveform(longArrayOf(0, 40, 40, 60), -1)
            "tap" -> VibrationEffect.createOneShot(18, VibrationEffect.DEFAULT_AMPLITUDE)
            else -> VibrationEffect.createOneShot(32, VibrationEffect.DEFAULT_AMPLITUDE)
        }
        runCatching { vibrator.vibrate(effect) }
    }

    fun handle(id: String, rawJson: String, serverId: String? = null) {
        val body = runCatching { JSONObject(rawJson) }.getOrElse { JSONObject() }
        handle(id, body, serverId)
    }

    fun handle(
        id: String,
        body: JSONObject,
        serverId: String? = null,
        sourceOrigin: String? = null,
        isMainFrame: Boolean = false,
    ) {
        val cmd = body.optString("cmd", "")
        val targetServerId = serverId ?: ServerStore.activeServerId
        mainHandler.post {
            when (cmd) {
                "startScanning" -> {
                    panel = ScanMode.fromRaw(body.optString("mode"), ScanMode.CODES)
                    reply(id, true, null)
                }
                "stopScanning" -> {
                    panel = null
                    reply(id, true, null)
                }
                "scanOnce" -> {
                    val mode = ScanMode.fromRaw(body.optString("mode"), ScanMode.LABEL)
                    scanOnce(mode) { reading ->
                        reply(id, reading?.toJson() ?: JSONObject.NULL, null)
                    }
                }
                "readTag" -> {
                    val reader = tagReader
                    if (reader == null) {
                        reply(id, null, "This device can't read NFC chips.")
                        return@post
                    }
                    nfcPrompt = "Hold the back of your phone against the spool's chip (usually on the side of the spool)."
                    reader.read { result ->
                        mainHandler.post {
                            nfcPrompt = null
                            result.fold(
                                onSuccess = { reply(id, it, null) },
                                onFailure = { reply(id, null, it.message ?: "Couldn't read chip.") },
                            )
                        }
                    }
                }
                "writeTag" -> {
                    val reader = tagReader
                    if (reader == null) {
                        reply(id, null, "This device can't write NFC chips.")
                        return@post
                    }
                    val expectUid = body.optString("expectUid", "").ifEmpty { null }
                    val ndef = body.optString("ndef", "").ifEmpty { null }
                        ?.let { runCatching { Base64.decode(it, Base64.DEFAULT) }.getOrNull() }
                    val pages = body.optString("pages", "").ifEmpty { null }
                        ?.let { runCatching { Base64.decode(it, Base64.DEFAULT) }.getOrNull() }
                    val startPage = body.optInt("startPage", 4)
                    val job = TagReader.WriteJob(expectUid = expectUid, ndef = ndef, startPage = startPage, pages = pages)
                    nfcPrompt = "Hold the sticker against the back of your phone to write it."
                    reader.write(job) { result ->
                        mainHandler.post {
                            nfcPrompt = null
                            result.fold(
                                onSuccess = { reply(id, it, null) },
                                onFailure = { reply(id, null, it.message ?: "Couldn't write chip.") },
                            )
                        }
                    }
                }
                "haptic" -> {
                    haptic(body.optString("kind", "success"))
                    reply(id, true, null)
                }
                "saveToken" -> {
                    val token = body.optString("token", "")
                    if (token.isNotEmpty() && targetServerId != null) {
                        ServerStore.saveToken(targetServerId, token)
                    }
                    reply(id, true, null)
                }
                "addresses" -> {
                    val arr = body.optJSONArray("urls")
                    val urls = if (arr != null) List(arr.length()) { arr.optString(it) } else emptyList()
                    HubAddresses.addLearned(urls, serverId = targetServerId)
                    onAddressesChanged?.invoke()
                    reply(id, true, null)
                }
                "openAddresses" -> {
                    onOpenAddresses?.invoke()
                    reply(id, true, null)
                }
                "openSettings" -> {
                    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.fromParts("package", context.packageName, null)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    runCatching { context.startActivity(intent) }
                    reply(id, true, null)
                }
                "copy" -> {
                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newPlainText("SpoolBook", body.optString("text", "")))
                    reply(id, true, null)
                }
                "open" -> {
                    val url = body.optString("url", "")
                    if (url.startsWith("https://")) webView?.loadUrl(url)
                    reply(id, true, null)
                }
                "openSite" -> {
                    val url = body.optString("url", "")
                    if (!url.startsWith("https://") && !url.startsWith("http://")) {
                        reply(id, null, "That isn't a web address.")
                        return@post
                    }
                    val host = runCatching { Uri.parse(url).host }.getOrNull() ?: "Model site"
                    val name = body.optString("name", "").ifBlank { host }
                    site = SiteRequest(url = url, name = name)
                    reply(id, true, null)
                }
                "fullScreen" -> {
                    inFullScreen = body.optBoolean("on", false)
                    reply(id, true, null)
                }
                "connectionButtonRoom" -> {
                    val roomObj = body.optJSONObject("room")
                    buttonRoom = if (roomObj != null) {
                        val r = roomObj.optDouble("right", Double.NaN)
                        val t = roomObj.optDouble("top", Double.NaN)
                        val h = roomObj.optDouble("height", Double.NaN)
                        if (r.isFinite() && t.isFinite() && h.isFinite()) {
                            ConnectionButtonRoom(right = r.toFloat(), top = t.toFloat(), height = h.toFloat())
                        } else null
                    } else null
                    reply(id, true, null)
                }
                "reconnect" -> {
                    Log.i(TAG, "reconnect asked by the page")
                    panel = null
                    onReconnect?.invoke()
                    reply(id, true, null)
                }
                "shoppingOfflineSaveCopy" -> {
                    val expected = origin ?: targetServerId?.let { ServerStore.server(it)?.addresses?.firstOrNull() }.orEmpty()
                    val ok = if (targetServerId != null && expected.isNotEmpty()) {
                        shoppingOfflineStore.saveCopy(
                            serverId = targetServerId,
                            expectedOrigin = expected,
                            sourceOrigin = sourceOrigin,
                            isMainFrame = isMainFrame,
                            json = body.optString("json", ""),
                        )
                    } else {
                        false
                    }
                    reply(id, ok, null)
                }
                "shoppingOfflineReadQueue" -> {
                    val expected = origin ?: targetServerId?.let { ServerStore.server(it)?.addresses?.firstOrNull() }.orEmpty()
                    val normExpected = ShoppingOfflineStore.normalizeOrigin(expected)
                    val normActual = ShoppingOfflineStore.normalizeOrigin(sourceOrigin)
                    val queue = if (targetServerId != null && isMainFrame && normExpected != null && normExpected == normActual) {
                        shoppingOfflineStore.readQueue(targetServerId)
                    } else {
                        "[]"
                    }
                    reply(id, queue, null)
                }
                "shoppingOfflineConfirmEntry" -> {
                    val expected = origin ?: targetServerId?.let { ServerStore.server(it)?.addresses?.firstOrNull() }.orEmpty()
                    val normExpected = ShoppingOfflineStore.normalizeOrigin(expected)
                    val normActual = ShoppingOfflineStore.normalizeOrigin(sourceOrigin)
                    val entryId = body.optString("entryId", "")
                    val ok = if (targetServerId != null && isMainFrame && normExpected != null && normExpected == normActual && entryId.isNotEmpty()) {
                        shoppingOfflineStore.confirmEntry(targetServerId, entryId)
                    } else {
                        false
                    }
                    reply(id, ok, null)
                }
                "forget" -> {
                    if (targetServerId != null) forgetServer(targetServerId) else forget()
                    reply(id, true, null)
                }
                else -> reply(id, null, "SpoolBook for Android doesn't know $cmd yet. Update the app.")
            }
        }
    }

    fun cancelNfc() {
        tagReader?.cancel()
        nfcPrompt = null
    }

    private fun reply(id: String, value: Any?, error: String?) {
        mainHandler.post {
            val web = webView ?: return@post
            val valJs = when (value) {
                null, JSONObject.NULL -> "null"
                is Boolean, is Number -> value.toString()
                is JSONObject -> value.toString()
                is JSONArray -> value.toString()
                is String -> JSONObject.quote(value)
                else -> JSONObject.quote(value.toString())
            }
            val errJs = if (error != null) JSONObject.quote(error) else "null"
            web.evaluateJavascript("window.__spoolbookReply(${JSONObject.quote(id)}, $valJs, $errJs)", null)
        }
    }

    /** Tells the web page to leave full screen when Android Back is pressed. */
    fun exitFullScreen() {
        webView?.post {
            webView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('spoolbook-exit-fullscreen'))",
                null,
            )
        }
    }
}
