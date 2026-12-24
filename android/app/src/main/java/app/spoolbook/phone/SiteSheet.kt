package app.spoolbook.phone

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.view.ViewGroup
import android.os.Message
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.OpenInBrowser
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.UUID

private val MODEL_EXTENSIONS = setOf("3mf", "stl", "obj", "step", "stp", "zip")

private sealed interface SiteNote {
    data class Sending(val name: String) : SiteNote
    data class Sent(val name: String, val id: String, val duplicate: Boolean) : SiteNote
    data class Failed(val message: String, val file: File?) : SiteNote
    data class Blocked(val url: String) : SiteNote
}

/**
 * Mirrors ios/SpoolBook/SiteSheet.swift.
 *
 * Opens a model site (Printables, MakerWorld, etc.) in a slide-up sheet.
 * Model downloads (3MF, STL, OBJ, STEP, ZIP) are intercepted and uploaded
 * straight to the Hub's `/api/upload` endpoint for Vault Incoming review.
 */
@OptIn(ExperimentalMaterial3Api::class)
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun SiteSheet(
    bridge: Bridge,
    request: SiteRequest,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val tempDir = remember(request.id) {
        File(context.cacheDir, "site-downloads/${UUID.randomUUID()}").apply { mkdirs() }
    }

    var title by remember { mutableStateOf(request.name) }
    var currentUrl by remember { mutableStateOf(request.url) }
    var canGoBack by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var progress by remember { mutableFloatStateOf(0f) }
    var note by remember { mutableStateOf<SiteNote?>(null) }
    var sending by remember { mutableStateOf(false) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }

    DisposableEffect(tempDir) {
        onDispose { tempDir.deleteRecursively() }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!sending) bridge.site = null },
        sheetState = sheetState,
    ) {
        Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.92f)) {
            // Top bar: Close, Back, Title/Host, Open in browser, Share
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = { if (!sending) bridge.site = null }) {
                    Icon(Icons.Default.Close, contentDescription = "Close")
                }
                IconButton(
                    onClick = { webViewRef?.goBack() },
                    enabled = canGoBack,
                ) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                }
                Column(modifier = Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = title.ifBlank { request.name },
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val host = runCatching { Uri.parse(currentUrl).host }.getOrNull().orEmpty()
                    val serverSuffix = if (ServerStore.servers().size >= 2) {
                        " · ${ServerStore.displayName(ServerStore.activeServer())}"
                    } else ""
                    Text(
                        text = host + serverSuffix,
                        fontSize = 11.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(
                    onClick = {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(currentUrl)))
                        }
                    },
                ) {
                    Icon(Icons.Default.OpenInBrowser, contentDescription = "Open in browser")
                }
                IconButton(
                    onClick = {
                        val share = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, currentUrl)
                        }
                        context.startActivity(Intent.createChooser(share, "Share link"))
                    },
                ) {
                    Icon(Icons.Default.Share, contentDescription = "Share")
                }
            }

            if (loading) {
                LinearProgressIndicator(
                    progress = { progress },
                    modifier = Modifier.fillMaxWidth().height(2.dp),
                )
            } else {
                HorizontalDivider()
            }

            AndroidView(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.setSupportMultipleWindows(true)
                        fun startDownload(url: String, userAgent: String, contentDisposition: String?, mimeType: String?) {
                            val pageUrl = currentUrl
                            if (!ModelSitePolicy.isDownloadAllowed(url, pageUrl)) {
                                note = SiteNote.Blocked(url)
                                return
                            }
                            val filename = URLUtil.guessFileName(url, contentDisposition, mimeType)
                                .ifBlank { "download" }
                            val pageTitle = title
                            sending = true
                            note = SiteNote.Sending(filename)
                            scope.launch {
                                val result = downloadAndUploadToVault(
                                    downloadUrl = url,
                                    filename = filename,
                                    userAgent = userAgent,
                                    pageUrl = pageUrl,
                                    pageTitle = pageTitle,
                                    siteName = request.name,
                                    tempDir = tempDir,
                                    bridge = bridge,
                                )
                                sending = false
                                note = result
                                if (result is SiteNote.Sent) bridge.haptic("success")
                            }
                        }
                        val handleExternalUrl = { targetUrl: String, fromTap: Boolean ->
                            if (fromTap) {
                                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl))) }
                            } else {
                                note = SiteNote.Blocked(targetUrl)
                            }
                        }
                        webChromeClient = object : WebChromeClient() {
                            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                                progress = newProgress / 100f
                                loading = newProgress < 100
                            }
                            override fun onReceivedTitle(view: WebView?, newTitle: String?) {
                                if (!newTitle.isNullOrBlank()) title = newTitle
                            }
                            override fun onCreateWindow(
                                view: WebView?,
                                isDialog: Boolean,
                                isUserGesture: Boolean,
                                resultMsg: Message?,
                            ): Boolean {
                                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                                val temp = WebView(ctx).apply {
                                    webViewClient = object : WebViewClient() {
                                        override fun shouldOverrideUrlLoading(
                                            popup: WebView,
                                            req: WebResourceRequest,
                                        ): Boolean {
                                            val target = req.url?.toString().orEmpty()
                                            if (ModelSitePolicy.isAllowed(target)) {
                                                view?.loadUrl(target)
                                            } else if (ModelSitePolicy.isModelFileLink(target, currentUrl)) {
                                                startDownload(target, popup.settings.userAgentString, null, null)
                                            } else if (target.isNotEmpty()) {
                                                handleExternalUrl(target, isUserGesture || req.hasGesture())
                                            }
                                            popup.destroy()
                                            return true
                                        }
                                    }
                                }
                                transport.webView = temp
                                resultMsg.sendToTarget()
                                return true
                            }
                        }
                        webViewClient = object : WebViewClient() {
                            // Android doesn't ask shouldOverrideUrlLoading about forms a page sends (POST).
                            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                                val scheme = url?.substringBefore(":")?.lowercase()
                                if ((scheme == "http" || scheme == "https") && !ModelSitePolicy.isAllowed(url)) {
                                    view.stopLoading()
                                    // By now the page may already show: leave it.
                                    if (view.canGoBack()) view.goBack() else view.loadUrl("about:blank")
                                    note = SiteNote.Blocked(url)
                                }
                            }

                            // The page that is really open, also when a page changes its own address.
                            // onPageFinished also names pages that were stopped before they opened.
                            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                                if (url != null) currentUrl = url
                                canGoBack = view.canGoBack()
                            }

                            override fun onPageFinished(view: WebView, url: String?) {
                                canGoBack = view.canGoBack()
                                loading = false
                            }
                            override fun shouldOverrideUrlLoading(
                                view: WebView,
                                req: WebResourceRequest,
                            ): Boolean {
                                if (!req.isForMainFrame) return false
                                val scheme = req.url?.scheme?.lowercase() ?: return false
                                if (scheme !in setOf("http", "https", "about", "blob", "data")) {
                                    runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, req.url)) }
                                    return true
                                }
                                if (scheme in setOf("about", "blob", "data")) return false
                                val target = req.url.toString()
                                if (ModelSitePolicy.isAllowed(target)) return false
                                if (ModelSitePolicy.isModelFileLink(target, currentUrl)) {
                                    startDownload(target, view.settings.userAgentString, null, null)
                                    return true
                                }
                                handleExternalUrl(target, req.hasGesture())
                                return true
                            }
                        }
                        setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
                            startDownload(url, userAgent, contentDisposition, mimeType)
                        }
                        webViewRef = this
                        if (ModelSitePolicy.isAllowed(request.url)) {
                            loadUrl(request.url)
                        } else {
                            note = SiteNote.Blocked(request.url)
                        }
                    }
                },
            )

            note?.let { active ->
                SiteBanner(
                    note = active,
                    sending = sending,
                    onShowVault = { id ->
                        bridge.site = null
                        bridge.emit("spoolbook-go", JSONObject().put("page", "vault").put("focus", id))
                    },
                    onShareFile = { file -> shareLocalFile(context, file) },
                    onOpenInBrowser = { url ->
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                        note = null
                    },
                    onDismiss = { note = null },
                )
            }
        }
    }
}

@Composable
private fun SiteBanner(
    note: SiteNote,
    sending: Boolean,
    onShowVault: (String) -> Unit,
    onShareFile: (File) -> Unit,
    onOpenInBrowser: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    Surface(tonalElevation = 4.dp, modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            when (note) {
                is SiteNote.Sending -> {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                    Text("Sending ${note.name} to your Vault…", modifier = Modifier.weight(1f))
                }
                is SiteNote.Sent -> {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, tint = Color(0xFF2E7D32))
                    Text(
                        if (note.duplicate) "${note.name} is already in your Vault."
                        else "${note.name} is in your Vault, waiting in Incoming review.",
                        modifier = Modifier.weight(1f),
                    )
                    Button(onClick = { onShowVault(note.id) }) { Text("Show") }
                }
                is SiteNote.Failed -> {
                    Icon(Icons.Default.Warning, contentDescription = null, tint = Color(0xFFED6C02))
                    Text(note.message, modifier = Modifier.weight(1f))
                    note.file?.let { file ->
                        OutlinedButton(onClick = { onShareFile(file) }) { Text("Share file") }
                    }
                }
                is SiteNote.Blocked -> {
                    Icon(Icons.Default.Warning, contentDescription = null, tint = Color(0xFFED6C02))
                    Text(ModelSitePolicy.BLOCKED_MESSAGE, modifier = Modifier.weight(1f))
                    Button(onClick = { onOpenInBrowser(note.url) }) { Text("Open in browser") }
                }
            }
            if (!sending) {
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Default.Close, contentDescription = "Dismiss")
                }
            }
        }
    }
}

private suspend fun downloadAndUploadToVault(
    downloadUrl: String,
    filename: String,
    userAgent: String?,
    pageUrl: String,
    pageTitle: String,
    siteName: String,
    tempDir: File,
    bridge: Bridge,
): SiteNote = withContext(Dispatchers.IO) {
    val file = File(tempDir, "${UUID.randomUUID()}/$filename").apply { parentFile?.mkdirs() }
    try {
        val cookie = CookieManager.getInstance().getCookie(downloadUrl)
        val dlReq = Request.Builder().url(downloadUrl).apply {
            if (!cookie.isNullOrEmpty()) header("Cookie", cookie)
            if (!userAgent.isNullOrEmpty()) header("User-Agent", userAgent)
            if (pageUrl.isNotEmpty()) header("Referer", pageUrl)
        }.build()
        OkHttpClient().newCall(dlReq).execute().use { resp ->
            if (!resp.isSuccessful) {
                return@withContext SiteNote.Failed("The download of $filename didn't finish (${resp.code}). Try it again on the site.", null)
            }
            resp.body?.byteStream()?.use { input ->
                file.outputStream().use { output -> input.copyTo(output) }
            } ?: return@withContext SiteNote.Failed("The download of $filename was empty.", null)
        }
    } catch (e: Exception) {
        return@withContext SiteNote.Failed("The download of $filename didn't finish: ${e.message}", null)
    }

    val ext = file.extension.lowercase()
    if (ext !in MODEL_EXTENSIONS) {
        return@withContext SiteNote.Failed(
            "$filename isn't a model file the Vault takes (3MF, STL, OBJ, STEP or ZIP).",
            file,
        )
    }

    val targetServerId = ServerStore.activeServerId
    val server = targetServerId?.let { ServerStore.server(it) }
    val targetPinned = server?.pinnedCA
    val token = targetServerId?.let { TokenStore.read(it) }
    if (server == null || targetPinned.isNullOrBlank() || token.isNullOrEmpty()) {
        return@withContext SiteNote.Failed(
            "This phone isn't connected to your SpoolBook Hub, so $filename couldn't be sent.",
            file,
        )
    }
    val bridgeOrigin = bridge.origin
    val originMatchesServer = !bridgeOrigin.isNullOrBlank() &&
        server.addresses.any { it.equals(bridgeOrigin, ignoreCase = true) }
    val origin = (if (originMatchesServer) bridgeOrigin else null) ?: server.addresses.firstOrNull()
    if (origin.isNullOrEmpty()) {
        return@withContext SiteNote.Failed(
            "This phone isn't connected to your SpoolBook Hub, so $filename couldn't be sent.",
            file,
        )
    }

    val enc = { s: String -> URLEncoder.encode(s, "UTF-8").replace("+", "%20") }
    val uploadReq = Request.Builder()
        .url("$origin/api/upload")
        .header("Authorization", "Bearer $token")
        .header("X-SpoolBook-Name", enc(filename))
        .apply {
            if (pageUrl.isNotEmpty()) header("X-SpoolBook-Page", enc(pageUrl))
            if (pageTitle.isNotEmpty()) header("X-SpoolBook-Title", enc(pageTitle))
            if (siteName.isNotEmpty()) header("X-SpoolBook-Site", enc(siteName))
        }
        .post(file.asRequestBody("application/octet-stream".toMediaType()))
        .build()

    return@withContext try {
        HubTrust.okHttpClient(
            timeoutSeconds = 900,
            requirePinnedCA = true,
            serverId = targetServerId,
            pinnedOverride = targetPinned,
        ).newCall(uploadReq).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            val json = runCatching { JSONObject(raw) }.getOrElse { JSONObject() }
            if (resp.code != 200) {
                val err = json.optString("error", "").ifBlank { "the Hub said no" }
                return@withContext SiteNote.Failed("$filename couldn't go to your Vault: $err.", file)
            }
            val shown = json.optString("title", "").ifBlank { filename }
            val id = json.optString("id", "")
            val dup = json.optBoolean("duplicate", false)
            file.parentFile?.deleteRecursively()
            SiteNote.Sent(shown, id, dup)
        }
    } catch (e: Exception) {
        SiteNote.Failed("$filename couldn't reach your Hub: ${e.message}", file)
    }
}

private fun shareLocalFile(context: Context, file: File) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "*/*"
        putExtra(Intent.EXTRA_STREAM, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(intent, "Share file"))
}
