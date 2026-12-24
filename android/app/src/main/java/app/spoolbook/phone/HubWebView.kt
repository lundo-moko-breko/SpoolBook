package app.spoolbook.phone

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.util.Log
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Mirrors ios/SpoolBook/HubWebView.swift.
 *
 * Hosts the Hub's web app in an Android WebView with `window.spoolbookNative`
 * injected at document start strictly on paired Hub origins, a main-frame-only
 * WebMessage bridge (`WebViewCompat.addWebMessageListener`), Hub CA verification
 * via [HubTrust], and automatic fallback across the Hub's known addresses.
 *
 * When the main page itself fails to load (or TLS refuses a mismatched CA),
 * delegates back to the native [ConnectionView] via [onLoadFailed] instead of
 * showing an HTML error page. Certificate refusal details are tracked per
 * request URL — never via shared static state.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun HubWebView(
    bridge: Bridge,
    startUrl: String,
    onPageFinished: () -> Unit,
    onLoadFailed: (failingUrl: String, state: AddressProbeState, detail: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val tried = remember(startUrl) { mutableSetOf<String>() }

    val webView = remember(startUrl) {
        var scriptHandler: ScriptHandler? = null
        var registeredOrigins: Set<String> = emptySet()
        val refusedByUrl = ConcurrentHashMap<String, String>()
        var reportedFailure = false
        // Set off the main thread when a page load was stopped before it left the phone.
        val blocked = AtomicBoolean(false)

        fun registerBridgeBindings(view: WebView) {
            val origins = HubAddresses.allowedOrigins(startUrl)
            if (origins.isEmpty() || origins == registeredOrigins) return
            registeredOrigins = origins

            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                scriptHandler?.remove()
                scriptHandler = WebViewCompat.addDocumentStartJavaScript(
                    view,
                    Bridge.script(TokenStore.read()),
                    origins,
                )
            }

            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.removeWebMessageListener(view, "_spoolbookAndroid")
                WebViewCompat.addWebMessageListener(
                    view,
                    "_spoolbookAndroid",
                    origins,
                    object : WebViewCompat.WebMessageListener {
                        override fun onPostMessage(
                            webView: WebView,
                            message: WebMessageCompat,
                            sourceOrigin: Uri,
                            isMainFrame: Boolean,
                            replyProxy: JavaScriptReplyProxy,
                        ) {
                            val originStr = sourceOrigin.toString()
                            val currentAllowed = HubAddresses.allowedOrigins(startUrl)
                            if (!Bridge.isAllowedBridgeMessage(originStr, isMainFrame, currentAllowed)) {
                                Log.w(
                                    "SpoolBook.Bridge",
                                    "Rejected bridge message from origin=$originStr mainFrame=$isMainFrame",
                                )
                                return
                            }
                            val raw = message.data ?: return
                            val body = runCatching { JSONObject(raw) }.getOrNull() ?: return
                            val id = body.optString("id", "")
                            if (id.isEmpty()) return
                            bridge.handle(id, body)
                        }
                    },
                )
            }
        }

        WebView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

            registerBridgeBindings(this)
            bridge.onAddressesChanged = { registerBridgeBindings(this) }

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val host = request.origin?.host
                    val currentHost = runCatching { Uri.parse(url).host }.getOrNull()
                    if (host != null && host == currentHost) {
                        request.grant(request.resources)
                    } else {
                        request.deny()
                    }
                }
            }

            webViewClient = object : WebViewClient() {
                /**
                 * onReceivedSslError is only called for certificates Android doesn't trust. A server
                 * with an ordinary public certificate would load without a question and get the pairing
                 * token at document start. So before any page load, ask the address itself and go on
                 * only when its chain ends in the pinned CA. Runs on a WebView background thread.
                 */
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    if (!request.isForMainFrame || !HubTrust.hasPinnedCA()) return null
                    val target = request.url.toString()
                    val origin = HubAddresses.origin(target)
                    if (origin.isEmpty()) return null
                    val result = runBlocking { HubProbe.probeSingle(origin) }
                    if (HubProbe.reachedPinnedHub(result.state)) return null
                    blocked.set(true)
                    Log.w("SpoolBook.Net", "page load stopped, $origin isn't the paired Hub or didn't answer: ${result.detail}")
                    view.post {
                        if (!reportedFailure) {
                            reportedFailure = true
                            onLoadFailed(target, result.state, result.detail.orEmpty())
                        }
                    }
                    return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
                }

                override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                    if (blocked.get()) return
                    reportedFailure = false
                    url?.let { refusedByUrl.remove(it) }
                }

                override fun onPageFinished(view: WebView, loadedUrl: String?) {
                    val u = loadedUrl ?: return
                    if (!u.startsWith("https" + "://")) return
                    if (reportedFailure || blocked.get()) return
                    tried.clear()
                    refusedByUrl.clear()
                    val origin = HubAddresses.origin(u)
                    if (origin.isNotEmpty()) {
                        bridge.origin = origin
                        registerBridgeBindings(view)
                    }
                    bridge.flushPendingGo()
                    onPageFinished()
                    // Learn the Hub's other addresses for next time.
                    view.evaluateJavascript(
                        "fetch('/api/hub').then(r => r.json()).then(j => j.urls && window.spoolbookNative && window.spoolbookNative.addresses(j.urls)).catch(() => {})",
                        null,
                    )
                }

                override fun onReceivedSslError(
                    view: WebView,
                    handler: SslErrorHandler,
                    error: SslError,
                ) {
                    val failingUrl = error.url ?: startUrl
                    val uri = runCatching { Uri.parse(failingUrl) }.getOrNull()
                    val host = uri?.host
                    val port = uri?.port ?: 443
                    if (host.isNullOrEmpty()) {
                        handler.cancel()
                        return
                    }
                    val requirePinned = HubTrust.hasPinnedCA()
                    CoroutineScope(Dispatchers.IO).launch {
                        val result = HubTrust.verifyWebViewSslError(
                            host = host,
                            port = port,
                            webViewCert = error.certificate,
                            requirePinnedCA = requirePinned,
                        )
                        Log.i("SpoolBook.Net", "TLS $host:$port -> ${result.verdict} (${result.detail})")
                        withContext(Dispatchers.Main) {
                            val allowed = if (requirePinned) {
                                result.verdict == HubTrust.Verdict.TRUSTED && result.matchedPinnedCA
                            } else {
                                result.verdict == HubTrust.Verdict.TRUSTED || result.verdict == HubTrust.Verdict.SYSTEM
                            }
                            if (allowed) {
                                handler.proceed()
                            } else {
                                refusedByUrl[failingUrl] = result.detail
                                handler.cancel()
                                if (!reportedFailure) {
                                    reportedFailure = true
                                    val detail = "TLS $host:$port refused\nCertificate check: ${result.detail}"
                                    onLoadFailed(
                                        failingUrl,
                                        AddressProbeState.CertMismatch(result.detail),
                                        detail,
                                    )
                                }
                            }
                        }
                    }
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceError,
                ) {
                    if (!request.isForMainFrame) return
                    if (reportedFailure) return
                    val failingUrl = request.url.toString()
                    val certDetail = refusedByUrl.remove(failingUrl)
                    val unreachableCodes = setOf(
                        ERROR_HOST_LOOKUP,
                        ERROR_CONNECT,
                        ERROR_TIMEOUT,
                        ERROR_IO,
                    )
                    if (certDetail == null && error.errorCode in unreachableCodes) {
                        val failingOrigin = HubAddresses.origin(failingUrl)
                        if (failingOrigin.isNotEmpty()) tried.add(failingOrigin)
                        val next = HubAddresses.next(failingUrl, tried)
                        if (next != null) {
                            Log.i("SpoolBook.Net", "$failingOrigin unreachable (${error.errorCode}); trying $next")
                            view.loadUrl(next)
                            return
                        }
                    }
                    val detail = buildString {
                        append("WebView error ${error.errorCode}: ${error.description} · $failingUrl")
                        if (certDetail != null) append("\nCertificate check: $certDetail")
                    }
                    Log.e("SpoolBook.Net", "load failed: $detail")
                    val state = when {
                        certDetail != null -> AddressProbeState.CertMismatch(certDetail)
                        error.errorCode == ERROR_HOST_LOOKUP -> AddressProbeState.DnsNotFound
                        error.errorCode == ERROR_TIMEOUT -> AddressProbeState.TimedOut
                        error.errorCode == ERROR_CONNECT -> AddressProbeState.Refused
                        else -> AddressProbeState.Other(error.description?.toString() ?: "Load failed")
                    }
                    reportedFailure = true
                    onLoadFailed(failingUrl, state, detail)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val target = request.url ?: return false
                    val currentHost = runCatching { Uri.parse(view.url).host }.getOrNull()
                    if (request.isForMainFrame &&
                        (target.scheme == "http" || target.scheme == "https") &&
                        currentHost != null &&
                        target.host != currentHost
                    ) {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, target))
                        }
                        return true
                    }
                    return false
                }
            }

            bridge.webView = this
            loadUrl(startUrl)
        }
    }

    DisposableEffect(webView) {
        onDispose {
            if (bridge.webView === webView) {
                bridge.webView = null
            }
            bridge.onAddressesChanged = null
            webView.destroy()
        }
    }

    Box(modifier = modifier) {
        AndroidView(
            factory = { webView },
            modifier = Modifier.fillMaxSize(),
        )
    }
}
