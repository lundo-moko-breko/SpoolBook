package app.spoolbook.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Nfc
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Mirrors ios/SpoolBook/ContentView.swift.
 *
 * Manages the top-level phone app states:
 * - Unpaired -> [PairView]
 * - Paired, probing or unreachable -> native [ConnectionView] (never opens a blank white WebView)
 * - Connected -> [ScannerPanel] (when active) + slim [ReconnectingBar] (if offline) + [HubWebView]
 * - Overlays: [OneShotScanner], [SiteSheet], and the NFC prompt dialog.
 */
@Composable
fun ContentView(bridge: Bridge) {
    var hubOrigin by remember { mutableStateOf(HubAddresses.hubOrigin) }
    var pairLink by remember { mutableStateOf<String?>(null) }
    var startUrl by remember { mutableStateOf<String?>(null) }

    // Connection screen state
    var isFinding by remember { mutableStateOf(false) }
    var showActions by remember { mutableStateOf(false) }
    var probeResults by remember { mutableStateOf<List<AddressProbeResult>>(emptyList()) }
    var failureReason by remember { mutableStateOf<ConnectionReason?>(null) }
    var detailsText by remember { mutableStateOf("") }
    var probeGeneration by remember { mutableIntStateOf(0) }
    var retryAttempt by remember { mutableIntStateOf(0) }
    var nextRetryInSeconds by remember { mutableStateOf<Int?>(null) }
    var skipNextProbe by remember { mutableStateOf(false) }

    val lifecycleOwner = LocalLifecycleOwner.current

    fun triggerRetry(resetBackoff: Boolean) {
        if (resetBackoff) retryAttempt = 0
        skipNextProbe = false
        nextRetryInSeconds = null
        probeGeneration++
    }

    // Sync bridge callbacks and network/foreground watchers.
    DisposableEffect(bridge, lifecycleOwner) {
        bridge.watchNetwork()
        bridge.onForgot = {
            pairLink = null
            startUrl = null
            hubOrigin = ""
            isFinding = false
            showActions = false
            probeResults = emptyList()
            failureReason = null
            detailsText = ""
            retryAttempt = 0
            nextRetryInSeconds = null
        }
        bridge.onReconnect = {
            startUrl = null
            triggerRetry(resetBackoff = true)
        }
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                if (startUrl != null) {
                    bridge.emit("spoolbook-network", JSONObject().put("reason", "foreground"))
                } else if (hubOrigin.isNotEmpty()) {
                    triggerRetry(resetBackoff = true)
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            bridge.stopWatchingNetwork()
        }
    }

    // Retry automatically when the network changes while the connection screen is open.
    LaunchedEffect(bridge.networkChangeTick) {
        if (bridge.networkChangeTick > 0 && hubOrigin.isNotEmpty() && startUrl == null) {
            triggerRetry(resetBackoff = true)
        }
    }

    // Persist origin whenever the WebView lands on a new Hub address.
    LaunchedEffect(bridge.origin) {
        val o = bridge.origin
        if (!o.isNullOrEmpty() && o != hubOrigin) {
            hubOrigin = o
            HubAddresses.hubOrigin = o
        }
    }

    // Probe all known Hub addresses in parallel whenever paired and startUrl is null.
    LaunchedEffect(hubOrigin, startUrl, probeGeneration) {
        if (hubOrigin.isEmpty() || startUrl != null) return@LaunchedEffect
        if (skipNextProbe) {
            skipNextProbe = false
            return@LaunchedEffect
        }

        val candidates = (listOf(hubOrigin) + HubAddresses.all).distinct()
        isFinding = true
        showActions = false
        failureReason = null
        nextRetryInSeconds = null
        probeResults = candidates.map { AddressProbeResult(it, AddressProbeState.Trying) }

        val revealJob = launch {
            delay(ConnectionModel.ACTIONS_REVEAL_DELAY_MS)
            showActions = true
        }

        val offlineNow = bridge.checkOfflineNow()
        val isPairing = pairLink != null
        val summary = HubProbe.probeAll(
            bases = candidates,
            token = TokenStore.read(),
            isPairing = isPairing,
            isOffline = offlineNow,
            timeoutSeconds = 4,
            onUpdate = { updated ->
                probeResults = probeResults.map { if (it.address == updated.address) updated else it }
            },
        )
        revealJob.cancel()

        val winner = summary.winner
        if (winner != null) {
            summary.winnerInfo?.let { info ->
                ServerStore.setActiveNameIfBlank(info.name)
                if (info.urls.isNotEmpty()) HubAddresses.add(info.urls)
            }
            val resolved = pairLink?.let { HubAddresses.rebase(it, winner) } ?: winner
            pairLink = null
            if (winner != hubOrigin) {
                hubOrigin = winner
                HubAddresses.hubOrigin = winner
            }
            isFinding = false
            retryAttempt = 0
            startUrl = resolved
        } else {
            val reason = ConnectionModel.classify(
                results = summary.results,
                isOffline = offlineNow,
                localNetworkDenied = false,
            )
            probeResults = summary.results
            failureReason = reason
            detailsText = ConnectionModel.formatDetails(
                results = summary.results,
                certDetail = HubTrust.lastDetail,
            )
            isFinding = false
            showActions = true

            if (ConnectionModel.copyFor(reason).allowAutoRetry) {
                val waitSec = ConnectionModel.retryDelaySeconds(retryAttempt)
                retryAttempt++
                for (remaining in waitSec downTo 1) {
                    nextRetryInSeconds = remaining
                    delay(1_000L)
                }
                nextRetryInSeconds = null
                probeGeneration++
            }
        }
    }

    Surface(
        modifier = Modifier.fillMaxSize().safeDrawingPadding(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            when {
                hubOrigin.isNotEmpty() && startUrl == null -> {
                    ConnectionView(
                        isFinding = isFinding,
                        showActions = showActions,
                        results = probeResults,
                        reason = failureReason,
                        detailsText = detailsText,
                        nextRetryInSeconds = nextRetryInSeconds,
                        onRetry = { triggerRetry(resetBackoff = true) },
                        onResetConfirmed = { bridge.forget() },
                    )
                }
                startUrl != null -> {
                    Column(modifier = Modifier.fillMaxSize()) {
                        val panelMode = bridge.panel
                        AnimatedVisibility(
                            visible = panelMode != null,
                            enter = expandVertically(),
                            exit = shrinkVertically(),
                        ) {
                            if (panelMode != null) {
                                ScannerPanel(
                                    bridge = bridge,
                                    mode = panelMode,
                                    modifier = Modifier.height(if (panelMode == ScanMode.LABEL) 340.dp else 280.dp),
                                )
                            }
                        }
                        ReconnectingBar(visible = bridge.isOffline)
                        HubWebView(
                            bridge = bridge,
                            startUrl = startUrl!!,
                            onLoadFailed = { failingUrl, state, detail ->
                                val origin = HubAddresses.origin(failingUrl).ifEmpty { hubOrigin }
                                val res = listOf(AddressProbeResult(origin, state, detail))
                                probeResults = res
                                failureReason = ConnectionModel.classify(
                                    results = res,
                                    isOffline = bridge.checkOfflineNow(),
                                    localNetworkDenied = false,
                                )
                                detailsText = detail
                                isFinding = false
                                showActions = true
                                nextRetryInSeconds = null
                                skipNextProbe = true
                                startUrl = null
                            },
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                        )
                    }
                }
                else -> {
                    PairView(
                        bridge = bridge,
                        onLink = { link, alt ->
                            val origin = HubAddresses.origin(link)
                            ServerStore.beginNewServer(origin, alt)
                            HubTrust.beginPairing()
                            pairLink = link
                            hubOrigin = origin
                            startUrl = null
                            triggerRetry(resetBackoff = true)
                        },
                    )
                }
            }

            // Full-screen one-shot scanner overlay (QR pairing or single label).
            bridge.oneShot?.let { req ->
                OneShotScanner(bridge = bridge, request = req)
            }

            // Slide-up model-site browser sheet.
            bridge.site?.let { req ->
                SiteSheet(bridge = bridge, request = req)
            }

            // NFC scan/write prompt dialog.
            bridge.nfcPrompt?.let { prompt ->
                AlertDialog(
                    onDismissRequest = { bridge.cancelNfc() },
                    icon = { Icon(Icons.Default.Nfc, contentDescription = null) },
                    title = { Text("Ready to Scan") },
                    text = { Text(prompt) },
                    confirmButton = {},
                    dismissButton = {
                        TextButton(onClick = { bridge.cancelNfc() }) {
                            Text("Cancel")
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun PairView(
    bridge: Bridge,
    onLink: (link: String, alt: List<String>) -> Unit,
) {
    var typed by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 480.dp)
                .fillMaxWidth()
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Spacer(modifier = Modifier.height(12.dp))
            Image(
                painter = painterResource(R.drawable.emblem),
                contentDescription = "SpoolBook emblem",
                contentScale = ContentScale.Fit,
                modifier = Modifier.height(96.dp),
            )
            Text(
                text = "SpoolBook",
                style = MaterialTheme.typography.headlineLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = "On your computer, open SpoolBook, go to Settings, Devices, turn on sharing, and choose Pair a phone, tablet or Familiar. Then scan the code it shows.",
                textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Button(
                onClick = {
                    error = null
                    bridge.scanOnce(ScanMode.QR) { result ->
                        val parsed = result?.codes?.firstNotNullOfOrNull { (text, _) ->
                            HubAddresses.parsePairUrl(text)
                        }
                        if (parsed != null) {
                            onLink(parsed.first, parsed.second)
                        } else if (result != null) {
                            error = "That isn't a SpoolBook pairing code."
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth().height(52.dp),
            ) {
                Icon(Icons.Default.QrCodeScanner, contentDescription = null)
                Spacer(modifier = Modifier.size(8.dp))
                Text("Scan the pairing code")
            }

            error?.let { msg ->
                Text(text = msg, color = MaterialTheme.colorScheme.error)
            }

            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "Or paste the pairing link",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedTextField(
                        value = typed,
                        onValueChange = { typed = it; error = null },
                        placeholder = { Text("https" + "://spoolbook.local/pair#…") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Uri,
                            autoCorrectEnabled = false,
                        ),
                        modifier = Modifier.weight(1f),
                    )
                    Button(
                        onClick = {
                            val parsed = HubAddresses.parsePairUrl(typed)
                            if (parsed != null) {
                                onLink(parsed.first, parsed.second)
                            } else {
                                error = "That isn't a SpoolBook pairing link."
                            }
                        },
                    ) {
                        Text("Go")
                    }
                }
            }
        }
    }
}
