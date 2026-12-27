package app.spoolbook.phone

import androidx.compose.ui.platform.LocalConfiguration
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
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.activity.compose.BackHandler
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
    var activeServerId by remember { mutableStateOf(ServerStore.activeServerId.orEmpty()) }
    var servers by remember { mutableStateOf(ServerStore.servers()) }
    var hubOrigin by remember { mutableStateOf(HubAddresses.hubOrigin) }
    var activeOrigin by remember { mutableStateOf<String?>(null) }
    var pairLink by remember { mutableStateOf<String?>(null) }
    var startUrl by remember { mutableStateOf<String?>(null) }
    var showAddresses by remember { mutableStateOf(false) }
    var showConnectionPanel by remember { mutableStateOf(false) }
    var showAddServer by remember { mutableStateOf(false) }
    var showDemo by remember { mutableStateOf(false) }
    var showShoppingOffline by remember { mutableStateOf(false) }
    var offlineMetaTick by remember { mutableIntStateOf(0) }
    var pageLoaded by remember { mutableStateOf(false) }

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
    val demoAvailable = remember(context) { DemoAssets.isAvailable(context) }
    val offlineAvailable = remember(context) { ShoppingOfflineAssets.isAvailable(context) }
    val offlineMeta = remember(activeServerId, showConnectionPanel, showShoppingOffline, offlineMetaTick) {
        if (activeServerId.isNotEmpty()) bridge.shoppingOfflineStore.meta(activeServerId) else null
    }

    BackHandler(enabled = bridge.inFullScreen) {
        bridge.exitFullScreen()
    }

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

    fun syncServersFromStore() {
        val list = ServerStore.servers()
        servers = list
        val active = ServerStore.activeServer()
        activeServerId = active?.id.orEmpty()
        hubOrigin = active?.addresses?.firstOrNull().orEmpty()
    }

    fun switchToServer(id: String) {
        probeGuard.cancelActive()
        bridge.panel = null
        bridge.site = null
        bridge.origin = null
        bridge.lastHeardAtMs = null
        bridge.buttonRoom = null
        bridge.inFullScreen = false
        val target = ServerStore.switchServer(id) ?: return
        servers = ServerStore.servers()
        activeServerId = target.id
        hubOrigin = target.addresses.firstOrNull().orEmpty()
        activeOrigin = null
        pairLink = null
        startUrl = null
        showAddresses = false
        showConnectionPanel = false
        pageLoaded = false
        resetConnectionUi()
        triggerRetry(resetBackoff = true)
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
            bridge.origin = null
            bridge.lastHeardAtMs = null
            bridge.buttonRoom = null
            bridge.inFullScreen = false
            showAddresses = false
            resetConnectionUi()
            syncServersFromStore()
        }
        bridge.onReconnect = {
            reconnectingMisses = 0
            startUrl = null
            activeOrigin = null
            bridge.origin = null
            bridge.lastHeardAtMs = null
            bridge.buttonRoom = null
            bridge.inFullScreen = false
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
                    if (!showDemo) {
                        if (startUrl != null) {
                            bridge.emit("spoolbook-network", JSONObject().put("reason", "foreground"))
                            pingTriggerTick++
                        } else if (hubOrigin.isNotEmpty() && !isFinding) {
                            triggerRetry(resetBackoff = true)
                        }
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
    LaunchedEffect(bridge.networkChangeTick, showDemo) {
        if (bridge.networkChangeTick > 0 && !showDemo) {
            if (!showDemo && hubOrigin.isNotEmpty() && startUrl == null) {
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
    LaunchedEffect(activeServerId, startUrl, isForeground, pingTriggerTick, showDemo) {
        val activeUrl = startUrl ?: return@LaunchedEffect
        val capturedId = activeServerId
        val capturedPin = ServerStore.server(capturedId)?.pinnedCA
        if (!isForeground || showDemo) return@LaunchedEffect

        var immediate = pingTriggerTick > 0
        while (isActive) {
            if (!immediate) {
                delay(ConnectionModel.FOREGROUND_PING_INTERVAL_MS)
            }
            immediate = false
            if (!isActive || activeServerId != capturedId) break
            if (bridge.checkOfflineNow()) {
                reconnectingMisses = ConnectionModel.RECONNECTING_MISS_THRESHOLD
            } else {
                // The page may have moved to another of the Hub's addresses since it opened.
                val target = activeOrigin?.takeIf { it.isNotBlank() } ?: HubAddresses.origin(activeUrl)
                val ok = HubProbe.ping(target, serverId = capturedId, pinnedOverride = capturedPin)
                if (!isActive || activeServerId != capturedId) break
                if (ok) bridge.lastHeardAtMs = System.currentTimeMillis()
                reconnectingMisses = if (ok) 0 else (reconnectingMisses + 1)
            }
        }
    }

    // Probe all known Hub addresses in parallel whenever paired and startUrl is null.
    LaunchedEffect(activeServerId, hubOrigin, startUrl, probeGeneration, showDemo) {
        if (showDemo || hubOrigin.isEmpty() || startUrl != null) return@LaunchedEffect
        val capturedId = activeServerId.ifEmpty { ServerStore.activeServerId.orEmpty() }
        val capturedRec = ServerStore.server(capturedId) ?: ServerStore.activeServer() ?: return@LaunchedEffect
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

        val candidates = capturedRec.addresses.ifEmpty { listOfNotNull(hubOrigin.ifBlank { null }) }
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
        val capturedToken = TokenStore.read(capturedRec.id)
        val capturedPin = capturedRec.pinnedCA
        val summary = HubProbe.probeAll(
            bases = candidates,
            token = capturedToken,
            serverId = capturedRec.id,
            pinnedOverride = capturedPin,
            isPairing = isPairing,
            isOffline = offlineNow,
            timeoutSeconds = 4,
            primaryHeadStartMs = ConnectionModel.PRIMARY_HEAD_START_MS,
            onUpdate = { updated ->
                if (!probeGuard.shouldAccept(myGen, !isActive) || activeServerId != capturedRec.id) return@probeAll
                probeResults = probeResults.map { if (it.address == updated.address) updated else it }
            },
        )
        revealJob?.cancel()

        // Pairing a Hub that's already saved folds the new entry into the saved one as soon as its
        // certificate is known. Go on under the saved one; this search then starts again there.
        if (probeGuard.shouldAccept(myGen, !isActive) && ServerStore.server(capturedRec.id) == null) {
            syncServersFromStore()
            return@LaunchedEffect
        }
        if (!probeGuard.shouldAccept(myGen, !isActive) || activeServerId != capturedRec.id) return@LaunchedEffect

        val winner = summary.winner
        if (winner != null) {
            bridge.lastHeardAtMs = System.currentTimeMillis()
            summary.winnerInfo?.let { info ->
                ServerStore.setNameIfBlank(capturedRec.id, info.name)
                if (info.urls.isNotEmpty()) HubAddresses.addLearned(info.urls, serverId = capturedRec.id)
                servers = ServerStore.servers()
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
        color = if (bridge.panel != null || bridge.oneShot != null) androidx.compose.ui.graphics.Color.Black else MaterialTheme.colorScheme.background,
    ) {
        val pillState = when {
            bridge.isOffline -> ConnectionButtonState.OFFLINE
            startUrl != null -> if (reconnectingMisses >= ConnectionModel.RECONNECTING_MISS_THRESHOLD) {
                ConnectionButtonState.OFFLINE
            } else {
                ConnectionButtonState.CONNECTED
            }
            isFinding -> ConnectionButtonState.CHECKING
            else -> ConnectionButtonState.OFFLINE
        }

        Box(modifier = Modifier.fillMaxSize()) {
            when {
                hubOrigin.isNotEmpty() && startUrl == null -> {
                    val activeRec = ServerStore.server(activeServerId) ?: ServerStore.activeServer()
                    ConnectionView(
                        serverName = ServerStore.displayName(activeRec),
                        serverCount = servers.size,
                        isFinding = isFinding,
                        showActions = showActions,
                        results = probeResults,
                        reason = failureReason,
                        detailsText = detailsText,
                        nextRetryInSeconds = nextRetryInSeconds,
                        onRetry = { triggerRetry(resetBackoff = true) },
                        onOpenAddresses = { showAddresses = true },
                        onSwitchServer = if (servers.size >= 2) ({ showConnectionPanel = true }) else null,
                        onOpenShoppingMode = if (offlineAvailable && offlineMeta?.hasCopy == true) ({ showShoppingOffline = true }) else null,
                        onTryDemo = if (demoAvailable) ({ showDemo = true }) else null,
                        onResetConfirmed = {
                            // Cancel any running probe first so a late TLS callback
                            // cannot write into cleared state.
                            val idToForget = activeServerId.ifEmpty { ServerStore.activeServerId }
                            probeGuard.cancelActive()
                            startUrl = null
                            activeOrigin = null
                            bridge.origin = null
                            bridge.lastHeardAtMs = null
                            bridge.buttonRoom = null
                            bridge.inFullScreen = false
                            pairLink = null
                            showAddresses = false
                            resetConnectionUi()
                            if (idToForget != null) bridge.forgetServer(idToForget) else bridge.forget()
                            syncServersFromStore()
                        },
                    )
                }
                startUrl != null -> {
                    val capturedRec = ServerStore.server(activeServerId) ?: ServerStore.activeServer()
                    val capturedId = capturedRec?.id ?: activeServerId
                    val capturedPin = capturedRec?.pinnedCA
                    val capturedToken = if (capturedId.isNotEmpty()) TokenStore.read(capturedId) else TokenStore.read()
                    val capturedAddrs = capturedRec?.addresses ?: HubAddresses.all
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
                                    modifier = Modifier.height(
                                        // Never more than most of a phone held sideways.
                                        minOf(if (panelMode == ScanMode.LABEL) 420 else 280, LocalConfiguration.current.screenHeightDp * 3 / 4).dp,
                                    ),
                                )
                            }
                        }
                        ReconnectingBar(
                            visible = !showDemo && (bridge.isOffline || reconnectingMisses >= ConnectionModel.RECONNECTING_MISS_THRESHOLD),
                        )
                        // The pairing page and pages from an older Hub leave no room for the connection
                        // button. With several servers saved, give it a row of its own, so there's
                        // always a way to another server.
                        var roomSeen by remember(capturedId, startUrl) { mutableStateOf(false) }
                        var ownRow by remember(capturedId, startUrl) { mutableStateOf(false) }
                        LaunchedEffect(capturedId, startUrl, bridge.buttonRoom, pageLoaded) {
                            if (bridge.buttonRoom != null) {
                                roomSeen = true
                                ownRow = false
                            } else if (pageLoaded && !roomSeen) {
                                delay(3_000L)
                                ownRow = true
                            }
                        }
                        if (!showDemo && ownRow && servers.size >= 2) {
                            Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
                                ConnectionButton(
                                    state = pillState,
                                    onClick = {
                                        servers = ServerStore.servers()
                                        showConnectionPanel = true
                                    },
                                    modifier = Modifier.align(Alignment.CenterEnd),
                                )
                            }
                        }
                        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                            HubWebView(
                                bridge = bridge,
                                serverId = capturedId,
                                pinnedCA = capturedPin,
                                token = capturedToken,
                                allowedAddresses = capturedAddrs,
                                startUrl = startUrl!!,
                                onPageFinished = {
                                    if (activeServerId != capturedId) return@HubWebView
                                    pageLoaded = true
                                    retryAttempt = 0
                                    reconnectingMisses = 0
                                    hasCompletedInitialSearch = false
                                },
                                onLoadFailed = { failingUrl, state, detail ->
                                    if (activeServerId != capturedId) return@HubWebView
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
                                    pageLoaded = false
                                    startUrl = null
                                    activeOrigin = null
                                    bridge.origin = null
                                    bridge.buttonRoom = null
                                    bridge.inFullScreen = false
                                    triggerRetry(resetBackoff = false, delaySeconds = waitSec)
                                },
                                modifier = Modifier.fillMaxSize(),
                            )
                            if (!showDemo) {
                                bridge.buttonRoom?.let { room ->
                                    ConnectionButton(
                                        state = pillState,
                                        compact = true,
                                        onClick = {
                                            servers = ServerStore.servers()
                                            showConnectionPanel = true
                                        },
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .padding(
                                                top = (room.top - maxOf(0f, (44f - room.height) / 2f)).coerceAtLeast(0f).dp,
                                                end = room.right.coerceAtLeast(0f).dp,
                                            ),
                                    )
                                }
                            }
                        }
                    }
                }
                else -> {
                    PairView(
                        bridge = bridge,
                        onTryDemo = if (demoAvailable) ({ showDemo = true }) else null,
                        onLink = { parsed ->
                            val origin = HubAddresses.origin(parsed.url)
                            val rec = ServerStore.beginNewServer(origin, parsed.alt)
                            HubTrust.beginPairing(parsed.caPrefix, serverId = rec?.id)
                            pairLink = parsed.url
                            activeServerId = rec?.id.orEmpty()
                            servers = ServerStore.servers()
                            hubOrigin = origin
                            activeOrigin = null
                            bridge.origin = null
                            bridge.lastHeardAtMs = null
                            bridge.buttonRoom = null
                            bridge.inFullScreen = false
                            startUrl = null
                            resetConnectionUi()
                            triggerRetry(resetBackoff = true)
                        },
                    )
                }
            }

            if (hubOrigin.isNotEmpty() && startUrl == null) {
                ConnectionButton(
                    state = pillState,
                    onClick = {
                        servers = ServerStore.servers()
                        showConnectionPanel = true
                    },
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(top = 8.dp, end = 12.dp),
                )
            }

            if (showConnectionPanel) {
                val activeRec = ServerStore.server(activeServerId) ?: ServerStore.activeServer()
                ConnectionPanelView(
                    bridge = bridge,
                    activeServer = activeRec,
                    servers = servers,
                    buttonState = pillState,
                    activeOrigin = if (startUrl != null) activeOrigin else null,
                    lastHeardAtMs = bridge.lastHeardAtMs,
                    pageLoaded = pageLoaded,
                    probeResults = probeResults,
                    onCheckNow = {
                        if (startUrl != null) pingTriggerTick++ else triggerRetry(resetBackoff = true)
                    },
                    onReconnect = {
                        reconnectingMisses = 0
                        pageLoaded = false
                        startUrl = null
                        activeOrigin = null
                        bridge.origin = null
                        bridge.lastHeardAtMs = null
                        bridge.buttonRoom = null
                        bridge.inFullScreen = false
                        resetConnectionUi()
                        triggerRetry(resetBackoff = true)
                    },
                    onSwitchServer = { id -> switchToServer(id) },
                    onAddServer = { showAddServer = true },
                    onRenameServer = { id, newName ->
                        ServerStore.renameServer(id, newName)
                        servers = ServerStore.servers()
                    },
                    onRemoveServer = { id ->
                        probeGuard.cancelActive()
                        bridge.forgetServer(id)
                        pageLoaded = false
                        startUrl = null
                        activeOrigin = null
                        bridge.origin = null
                        bridge.lastHeardAtMs = null
                        bridge.buttonRoom = null
                        bridge.inFullScreen = false
                        syncServersFromStore()
                        if (hubOrigin.isNotEmpty()) triggerRetry(resetBackoff = true)
                    },
                    onOpenAddresses = { showAddresses = true },
                    onResetConfirmed = {
                        val idToForget = activeServerId.ifEmpty { ServerStore.activeServerId }
                        probeGuard.cancelActive()
                        pageLoaded = false
                        startUrl = null
                        activeOrigin = null
                        bridge.origin = null
                        bridge.lastHeardAtMs = null
                        bridge.buttonRoom = null
                        bridge.inFullScreen = false
                        pairLink = null
                        showAddresses = false
                        resetConnectionUi()
                        if (idToForget != null) bridge.forgetServer(idToForget) else bridge.forget()
                        syncServersFromStore()
                    },
                    offlineMeta = offlineMeta,
                    onOpenShoppingMode = if (offlineAvailable && offlineMeta?.hasCopy == true) ({ showShoppingOffline = true }) else null,
                    onSetOfflineEnabled = { enabled ->
                        if (activeServerId.isNotEmpty()) {
                            bridge.shoppingOfflineStore.setEnabled(activeServerId, enabled)
                            offlineMetaTick++
                        }
                    },
                    onRemoveOfflineData = {
                        if (activeServerId.isNotEmpty()) {
                            bridge.shoppingOfflineStore.removeData(activeServerId)
                            offlineMetaTick++
                        }
                    },
                    onTryDemo = if (demoAvailable) ({ showDemo = true }) else null,
                    onDismiss = { showConnectionPanel = false },
                )
            }

            if (showAddServer) {
                androidx.compose.ui.window.Dialog(
                    onDismissRequest = { showAddServer = false },
                    properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false),
                ) {
                    Surface(
                        modifier = Modifier.fillMaxSize().safeDrawingPadding(),
                        color = MaterialTheme.colorScheme.background,
                    ) {
                        Column(modifier = Modifier.fillMaxSize()) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "Add a server",
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.Bold,
                                )
                                TextButton(onClick = { showAddServer = false }) { Text("Cancel") }
                            }
                            PairView(
                                bridge = bridge,
                                onLink = { parsed ->
                                    showAddServer = false
                                    val origin = HubAddresses.origin(parsed.url)
                                    val rec = ServerStore.beginNewServer(origin, parsed.alt)
                                    HubTrust.beginPairing(parsed.caPrefix, serverId = rec?.id)
                                    pairLink = parsed.url
                                    activeServerId = rec?.id.orEmpty()
                                    servers = ServerStore.servers()
                                    hubOrigin = origin
                                    activeOrigin = null
                                    bridge.origin = null
                                    bridge.lastHeardAtMs = null
                                    bridge.buttonRoom = null
                                    bridge.inFullScreen = false
                                    pageLoaded = false
                                    startUrl = null
                                    resetConnectionUi()
                                    triggerRetry(resetBackoff = true)
                                },
                            )
                        }
                    }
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

            if (showShoppingOffline && activeServerId.isNotEmpty()) {
                val hubBackNow = startUrl != null && !bridge.isOffline &&
                    reconnectingMisses < ConnectionModel.RECONNECTING_MISS_THRESHOLD
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = SystemBarAppearance.pageColor ?: MaterialTheme.colorScheme.background,
                ) {
                    ShoppingOfflineWebView(
                        serverId = activeServerId,
                        store = bridge.shoppingOfflineStore,
                        hubBack = hubBackNow,
                        onScanOnce = { done ->
                            bridge.scanOnce(ScanMode.LABEL) { reading ->
                                done(reading?.toJson()?.toString())
                            }
                        },
                        onLeave = {
                            showShoppingOffline = false
                            offlineMetaTick++
                            bridge.emit("spoolbook-offline-left", JSONObject())
                        },
                        onOpenLiveShopping = {
                            showShoppingOffline = false
                            offlineMetaTick++
                            if (startUrl != null) {
                                bridge.emit("spoolbook-offline-left", JSONObject())
                                bridge.emit("spoolbook-go", JSONObject().put("page", "shopping"))
                            } else {
                                triggerRetry(resetBackoff = true)
                            }
                        },
                    )
                }
            }

            if (showDemo) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = SystemBarAppearance.pageColor ?: MaterialTheme.colorScheme.background,
                ) {
                    DemoWebView(onLeave = { showDemo = false })
                }
            }
        }
    }
}

@Composable
private fun PairView(
    bridge: Bridge,
    onTryDemo: (() -> Unit)? = null,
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

            if (onTryDemo != null) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    OutlinedButton(
                        onClick = onTryDemo,
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                    ) {
                        Text("Try the demo")
                    }
                    Text(
                        text = "See SpoolBook with sample spools and a pretend printer. No server needed.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                }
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
            PrivacyPolicyLink()
        }
    }
}
