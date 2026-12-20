package app.spoolbook.phone

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Mirrors ios/SpoolBook/HubWebView.swift.
 *
 * Hosts the Hub's web app in an Android WebView with `window.spoolbookNative`
 * injected at document start, Hub CA verification via [HubTrust], and automatic
 * fallback across the Hub's known addresses when one doesn't answer.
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

    val webView = remember(startUrl) {
        WebView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

            val injectScript = Bridge.script(TokenStore.read())
            addJavascriptInterface(
                object {
                    @JavascriptInterface
                    fun postMessage(id: String, json: String) {
                        bridge.handle(id, json)
                    }
                },
                "_spoolbookAndroid",
            )
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(this, injectScript, setOf("*"))
            }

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
                override fun onPageFinished(view: WebView, loadedUrl: String?) {
                    val u = loadedUrl ?: return
                    if (!u.startsWith("https://")) return
                    tried.clear()
                    val origin = HubAddresses.origin(u)
                    if (origin.isNotEmpty()) {
                        bridge.origin = origin
                        HubAddresses.add(listOf(origin), first = true)
                    }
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
                                    showErrorPage(
                                        view = view,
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
                    showErrorPage(
                        view = view,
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
            webView.destroy()
        }
    }

    AndroidView(
        factory = { webView },
        modifier = modifier,
    )
}

private fun showErrorPage(
    view: WebView,
    failingUrl: String,
    summary: String,
    detailText: String,
    certRefused: Boolean,
) {
    val escDetail = detailText.replace("&", "&amp;").replace("<", "&lt;")
    val escSummary = summary.replace("&", "&amp;").replace("<", "&lt;")
    val escRetry = failingUrl.replace("'", "\\'")
    val detailBlock = """
        <pre id="d" style="white-space:pre-wrap;color:#666;font-size:12px;background:#f4f4f4;padding:8px;border-radius:8px">$escDetail</pre>
        <p><a href="#" onclick="window.spoolbookNative && window.spoolbookNative.copy(document.getElementById('d').innerText); this.textContent='Copied'; return false">Copy details</a></p>
    """.trimIndent()

    val body = if (certRefused) {
        HubTrust.REFUSED_PAGE + detailBlock
    } else {
        """
        <h2>Can't reach your SpoolBook</h2>
        <p>$escSummary</p>
        $detailBlock
        <p>Check that the computer sharing your library is on, SpoolBook is open there with sharing on, and this phone is on the same network.</p>
        <p><a href="#" onclick="window.spoolbookNative && window.spoolbookNative.open('$escRetry'); return false">Try again</a></p>
        """.trimIndent()
    }

    val html = """
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <body style="font:17px sans-serif;padding:24px;color:#333">$body
        <p><a href="#" onclick="window.spoolbookNative && window.spoolbookNative.forget(); return false">Pair again</a></p></body>
    """.trimIndent()
    view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
}
