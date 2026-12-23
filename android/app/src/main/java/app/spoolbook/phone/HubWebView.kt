package app.spoolbook.phone

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

private data class HubError(
    val failingUrl: String,
    val summary: String,
    val detailText: String,
    val certRefused: Boolean,
)

/**
 * Mirrors ios/SpoolBook/HubWebView.swift.
 *
 * Hosts the Hub's web app in an Android WebView with `window.spoolbookNative`
 * injected at document start strictly on paired Hub origins, a main-frame-only
 * WebMessage bridge (`WebViewCompat.addWebMessageListener`), Hub CA verification
 * via [HubTrust], and automatic fallback across the Hub's known addresses.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun HubWebView(
    bridge: Bridge,
    startUrl: String,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val tried = remember(startUrl) { mutableSetOf<String>() }
    var errorState by remember(startUrl) { mutableStateOf<HubError?>(null) }

    val webView = remember(startUrl) {
        var scriptHandler: ScriptHandler? = null
        var registeredOrigins: Set<String> = emptySet()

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
                override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                    if (url != null && url.startsWith("https://")) {
                        errorState = null
                    }
                }

                override fun onPageFinished(view: WebView, loadedUrl: String?) {
                    val u = loadedUrl ?: return
                    if (!u.startsWith("https://")) return
                    errorState = null
                    tried.clear()
                    val origin = HubAddresses.origin(u)
                    if (origin.isNotEmpty()) {
                        bridge.origin = origin
                        HubAddresses.add(listOf(origin), first = true)
                        registerBridgeBindings(view)
                    }
                    bridge.flushPendingGo()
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
                    val uri = runCatching { Uri.parse(error.url) }.getOrNull()
                    val host = uri?.host
                    val port = uri?.port ?: 443
                    if (host.isNullOrEmpty()) {
                        handler.cancel()
                        return
                    }
                    CoroutineScope(Dispatchers.IO).launch {
                        val verdict = HubTrust.verifyWebViewSslError(host, port, error.certificate)
                        Log.i("SpoolBook.Net", "TLS $host:$port -> $verdict (${HubTrust.lastDetail.orEmpty()})")
                        withContext(Dispatchers.Main) {
                            when (verdict) {
                                HubTrust.Verdict.TRUSTED, HubTrust.Verdict.SYSTEM -> handler.proceed()
                                HubTrust.Verdict.REFUSED -> {
                                    handler.cancel()
                                    errorState = HubError(
                                        failingUrl = error.url ?: startUrl,
                                        summary = "Certificate check failed",
                                        detailText = "TLS $host:$port refused\nCertificate check: ${HubTrust.lastDetail.orEmpty()}",
                                        certRefused = true,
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
                    val failingUrl = request.url.toString()
                    val unreachableCodes = setOf(
                        ERROR_HOST_LOOKUP,
                        ERROR_CONNECT,
                        ERROR_TIMEOUT,
                        ERROR_IO,
                    )
                    if (error.errorCode in unreachableCodes) {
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
                        HubTrust.lastDetail?.let { append("\nCertificate check: $it") }
                    }
                    Log.e("SpoolBook.Net", "load failed: $detail")
                    errorState = HubError(
                        failingUrl = failingUrl,
                        summary = error.description?.toString() ?: "Couldn't reach your SpoolBook",
                        detailText = detail,
                        certRefused = HubTrust.lastRefused != null,
                    )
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
        errorState?.let { err ->
            HubErrorOverlay(
                error = err,
                onCopy = {
                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newPlainText("SpoolBook", err.detailText))
                },
                onRetry = {
                    errorState = null
                    webView.loadUrl(err.failingUrl)
                },
                onForget = {
                    errorState = null
                    bridge.forget()
                },
            )
        }
    }
}

@Composable
private fun HubErrorOverlay(
    error: HubError,
    onCopy: () -> Unit,
    onRetry: () -> Unit,
    onForget: () -> Unit,
) {
    var copied by remember(error.detailText) { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = if (error.certRefused) {
                    "This isn't the SpoolBook you paired with"
                } else {
                    "Can't reach your SpoolBook"
                },
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = if (error.certRefused) {
                    "The computer at this address has a different certificate than when you paired. That happens if SpoolBook was reinstalled or its keychain item was reset, or if something else is answering at this address."
                } else {
                    error.summary
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (!error.certRefused) {
                Text(
                    text = "Check that the computer sharing your library is on, SpoolBook is open there with sharing on, and this phone is on the same network.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(
                text = error.detailText,
                style = MaterialTheme.typography.bodySmall,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(
                        MaterialTheme.colorScheme.surfaceVariant,
                        RoundedCornerShape(8.dp),
                    )
                    .padding(12.dp),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!error.certRefused) {
                    Button(onClick = onRetry) {
                        Text("Try again")
                    }
                }
                OutlinedButton(onClick = {
                    onCopy()
                    copied = true
                }) {
                    Text(if (copied) "Copied" else "Copy details")
                }
            }
            TextButton(onClick = onForget) {
                Text("Pair again")
            }
        }
    }
}
