package app.spoolbook.phone

import androidx.compose.ui.platform.LocalContext
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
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
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Mirrors ios/SpoolBook/ContentView.swift.
 *
 * Manages the top-level phone app states:
 * - Unpaired -> [PairView]
 * - Paired, probing or unreachable -> native [ConnectionView] (never opens a blank white WebView)
 * - Connected -> [ScannerPanel] (when active) + slim [ReconnectingBar] + [HubWebView]
 * - Overlays: [OneShotScanner], [SiteSheet], and the NFC prompt dialog.
 */
@Composable
fun ContentView(bridge: Bridge) {
    var hubOrigin by remember { mutableStateOf(HubAddresses.hubOrigin) }
    var activeOrigin by remember { mutableStateOf<String?>(null) }
    var pairLink by remember { mutableStateOf<String?>(null) }
    var startUrl by remember { mutableStateOf<String?>(null) }
    var showAddresses by remember { mutableStateOf(false) }

    // Connection screen state
    var isFinding by remember { mutableStateOf(false) }
    var showActions by remember { mutableStateOf(false) }
    var hasCompletedInitialSearch by remember { mutableStateOf(false) }
    var probeResults by remember { mutableStateOf<List<AddressProbeResult>>(emptyList()) }
    var failureReason by remember { mutableStateOf<ConnectionReason?>(null) }
    var detailsText by remember { mutableStateOf("") }
    var probeGeneration by remember { mutableIntStateOf(0) }
    var retryAttempt by remember { mutableIntStateOf(0) }
    var nextRetryInSeconds by remember { mutableStateOf<Int?>(null) }
    var initialDelaySeconds by remember { mutableIntStateOf(0) }

    // Foreground reachability check state for the ReconnectingBar
    var isForeground by remember { mutableStateOf(true) }
    var reconnectingMisses by remember { mutableIntStateOf(0) }
    var pingTriggerTick by remember { mutableIntStateOf(0) }

    val probeGuard = remember { ProbeUpdateGuard() }
    val lifecycleOwner = LocalLifecycleOwner.current
    val context = LocalContext.current

    fun resetConnectionUi() {
        isFinding = false
        showActions = false
        hasCompletedInitialSearch = false
        probeResults = emptyList()
        failureReason = null
        detailsText = ""
        retryAttempt = 0
        nextRetryInSeconds = null
        initialDelaySeconds = 0
        reconnectingMisses = 0
    }

    fun triggerRetry(resetBackoff: Boolean, delaySeconds: Int = 0) {
        if (resetBackoff) retryAttempt = 0
        initialDelaySeconds = delaySeconds
        nextRetryInSeconds = null
        probeGeneration++
    }

    // Android 17+: ask once there's a Hub to reach, then search again with the answer.
    val askLocalNetwork = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (hubOrigin.isNotEmpty() && startUrl == null) triggerRetry(resetBackoff = true)
    }
    LaunchedEffect(hubOrigin) {
        if (hubOrigin.isNotEmpty() && LocalNetwork.isDenied(context)) askLocalNetwork.launch(LocalNetwork.PERMISSION)
    }

    // Sync bridge callbacks and network/foreground watchers.
    DisposableEffect(bridge, lifecycleOwner) {
        bridge.watchNetwork()
        bridge.onForgot = {
            probeGuard.cancelActive()
            pairLink = null
            startUrl = null
            activeOrigin = null
            showAddresses = false
            hubOrigin = ""
            resetConnectionUi()
        }
        bridge.onReconnect = {
            reconnectingMisses = 0
            startUrl = null
            activeOrigin = null
            resetConnectionUi()
            triggerRetry(resetBackoff = true)
        }
        bridge.onOpenAddresses = {
            showAddresses = true
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    isForeground = true
                    if (startUrl != null) {
                        bridge.emit("spoolbook-network", JSONObject().put("reason", "foreground"))
                        pingTriggerTick++
                    } else if (hubOrigin.isNotEmpty() && !isFinding) {
                        triggerRetry(resetBackoff = true)
                    }
                }
                Lifecycle.Event.ON_PAUSE -> {
                    isForeground = false
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            bridge.stopWatchingNetwork()
        }
    }

    // Retry automatically when the network changes while the connection screen is open,
    // or ping immediately if a page is already open.
    LaunchedEffect(bridge.networkChangeTick) {
        if (bridge.networkChangeTick > 0) {
            if (hubOrigin.isNotEmpty() && startUrl == null) {
                triggerRetry(resetBackoff = true)
            } else if (startUrl != null && isForeground) {
                pingTriggerTick++
            }
        }
    }

    // Track the live in-use origin without reordering the user's saved address list.
    LaunchedEffect(bridge.origin) {
        val o = bridge.origin
        if (!o.isNullOrEmpty()) {
            activeOrigin = o
        }
    }

    // Quiet foreground reachability check every 15s while a Hub page is open.
    // Shows ReconnectingBar after 2 consecutive misses (or when offline), hides on first answer,
    // and pauses completely when backgrounded.
    LaunchedEffect(startUrl, isForeground, pingTriggerTick) {
        val activeUrl = startUrl ?: return@LaunchedEffect
        if (!isForeground) return@LaunchedEffect

        var immediate = pingTriggerTick > 0
        while (isActive) {
            if (!immediate) {
                delay(ConnectionModel.FOREGROUND_PING_INTERVAL_MS)
            }
            immediate = false
            if (!isActive) break
            if (bridge.checkOfflineNow()) {
                reconnectingMisses = ConnectionModel.RECONNECTING_MISS_THRESHOLD
            } else {
                // The page may have moved to another of the Hub's addresses since it opened.
                val target = activeOrigin?.takeIf { it.isNotBlank() } ?: HubAddresses.origin(activeUrl)
                val ok = HubProbe.ping(target)
                if (!isActive) break
                reconnectingMisses = if (ok) 0 else (reconnectingMisses + 1)
            }
        }
    }

    // Probe all known Hub addresses in parallel whenever paired and startUrl is null.
    LaunchedEffect(hubOrigin, startUrl, probeGeneration) {
        if (hubOrigin.isEmpty() || startUrl != null) return@LaunchedEffect
        val myGen = probeGuard.beginNext()

        val waitBeforeProbe = initialDelaySeconds
        initialDelaySeconds = 0
        if (waitBeforeProbe > 0) {
            isFinding = false
            for (remaining in waitBeforeProbe downTo 1) {
                if (!probeGuard.shouldAccept(myGen, !isActive)) return@LaunchedEffect
                nextRetryInSeconds = remaining
                delay(1_000L)
            }
            nextRetryInSeconds = null
        }

        if (!probeGuard.shouldAccept(myGen, !isActive)) return@LaunchedEffect

        val candidates = HubAddresses.all.ifEmpty { listOfNotNull(hubOrigin.ifBlank { null }) }
        isFinding = true
        nextRetryInSeconds = null
        // Only the very first search hides actions for up to 4s. Later retries keep
        // the reason, message, buttons, and open details in place.
        if (!hasCompletedInitialSearch) {
            showActions = false
            failureReason = null
        }
        probeResults = candidates.map { AddressProbeResult(it, AddressProbeState.Trying) }

        val revealJob = if (!hasCompletedInitialSearch) {
            launch {
                delay(ConnectionModel.ACTIONS_REVEAL_DELAY_MS)
                if (probeGuard.shouldAccept(myGen, !isActive)) {
                    showActions = true
                }
            }
        } else {
            null
        }

        val offlineNow = bridge.checkOfflineNow()
        val isPairing = pairLink != null
        val summary = HubProbe.probeAll(
            bases = candidates,
            token = TokenStore.read(),
            isPairing = isPairing,
            isOffline = offlineNow,
            timeoutSeconds = 4,
            primaryHeadStartMs = ConnectionModel.PRIMARY_HEAD_START_MS,
            onUpdate = { updated ->
                if (!probeGuard.shouldAccept(myGen, !isActive)) return@probeAll
                probeResults = probeResults.map { if (it.address == updated.address) updated else it }
            },
        )
        revealJob?.cancel()

        if (!probeGuard.shouldAccept(myGen, !isActive)) return@LaunchedEffect

        val winner = summary.winner
        if (winner != null) {
            summary.winnerInfo?.let { info ->
                ServerStore.setActiveNameIfBlank(info.name)
                if (info.urls.isNotEmpty()) HubAddresses.addLearned(info.urls)
            }
            val resolved = pairLink?.let { HubAddresses.rebase(it, winner) } ?: winner
            pairLink = null
            activeOrigin = winner
            isFinding = false
            // Do NOT reset retryAttempt here; only reset once the page finishes loading.
            startUrl = resolved
        } else {
            val reason = ConnectionModel.classify(
                results = summary.results,
                isOffline = offlineNow,
                localNetworkDenied = LocalNetwork.isDenied(context),
            )
            probeResults = summary.results
            failureReason = reason
            detailsText = ConnectionModel.formatDetails(
                results = summary.results,
                certDetail = null,
            )
            isFinding = false
            hasCompletedInitialSearch = true
            showActions = true

            if (ConnectionModel.copyFor(reason).allowAutoRetry) {
                val waitSec = ConnectionModel.retryDelaySeconds(retryAttempt, reason)
                retryAttempt++
                for (remaining in waitSec downTo 1) {
                    if (!probeGuard.shouldAccept(myGen, !isActive)) return@LaunchedEffect
                    nextRetryInSeconds = remaining
                    delay(1_000L)
                }
                nextRetryInSeconds = null
                if (probeGuard.shouldAccept(myGen, !isActive)) {
                    probeGeneration++
                }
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
                        onOpenAddresses = { showAddresses = true },
                        onResetConfirmed = {
                            // Cancel any running probe first so a late TLS callback
                            // cannot write into cleared state.
                            probeGuard.cancelActive()
                            hubOrigin = ""
                            activeOrigin = null
                            startUrl = null
                            pairLink = null
                            showAddresses = false
                            resetConnectionUi()
                            bridge.forget()
                        },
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
                        ReconnectingBar(
                            visible = bridge.isOffline || reconnectingMisses >= ConnectionModel.RECONNECTING_MISS_THRESHOLD,
                        )
                        HubWebView(
                            bridge = bridge,
                            startUrl = startUrl!!,
                            onPageFinished = {
                                retryAttempt = 0
                                reconnectingMisses = 0
                                hasCompletedInitialSearch = false
                            },
                            onLoadFailed = { failingUrl, state, detail ->
                                val origin = HubAddresses.origin(failingUrl).ifEmpty { activeOrigin ?: hubOrigin }
                                val res = listOf(AddressProbeResult(origin, state, detail))
                                val reason = ConnectionModel.classify(
                                    results = res,
                                    isOffline = bridge.checkOfflineNow(),
                                    localNetworkDenied = LocalNetwork.isDenied(context),
                                )
                                probeResults = res
                                failureReason = reason
                                detailsText = detail
                                isFinding = false
                                hasCompletedInitialSearch = true
                                showActions = true
                                reconnectingMisses = 0
                                val waitSec = ConnectionModel.retryDelaySeconds(retryAttempt, reason)
                                retryAttempt++
                                startUrl = null
                                activeOrigin = null
                                triggerRetry(resetBackoff = false, delaySeconds = waitSec)
                            },
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                        )
                    }
                }
                else -> {
                    PairView(
                        bridge = bridge,
                        onLink = { parsed ->
                            val origin = HubAddresses.origin(parsed.url)
                            ServerStore.beginNewServer(origin, parsed.alt)
                            HubTrust.beginPairing(parsed.caPrefix)
                            pairLink = parsed.url
                            hubOrigin = origin
                            activeOrigin = null
                            startUrl = null
                            resetConnectionUi()
                            triggerRetry(resetBackoff = true)
                        },
                    )
                }
            }

            if (showAddresses && hubOrigin.isNotEmpty()) {
                AddressesView(
                    bridge = bridge,
                    activeOrigin = if (startUrl != null) activeOrigin else null,
                    onAddressesChanged = {
                        val first = HubAddresses.hubOrigin
                        if (first.isNotEmpty()) hubOrigin = first
                        if (startUrl == null) triggerRetry(resetBackoff = true)
                    },
                    onDismiss = { showAddresses = false },
                )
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
    onLink: (HubAddresses.ParsedPairLink) -> Unit,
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
                            onLink(parsed)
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
                                onLink(parsed)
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
