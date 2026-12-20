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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Nfc
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.json.JSONObject

/**
 * Mirrors ios/SpoolBook/ContentView.swift.
 *
 * Manages the top-level phone app states:
 * - Unpaired -> [PairView]
 * - Paired, resolving fastest Hub address -> loading spinner + [HubProbe.fastest]
 * - Connected -> [ScannerPanel] (when active) + [HubWebView]
 * - Overlays: [OneShotScanner], [SiteSheet], and the NFC prompt dialog.
 */
@Composable
fun ContentView(bridge: Bridge) {
    var hubOrigin by remember { mutableStateOf(HubAddresses.hubOrigin) }
    var pairLink by remember { mutableStateOf<String?>(null) }
    var startUrl by remember { mutableStateOf<String?>(null) }

    val lifecycleOwner = LocalLifecycleOwner.current

    // Sync bridge callbacks and network/foreground watchers.
    DisposableEffect(bridge, lifecycleOwner) {
        bridge.watchNetwork()
        bridge.onForgot = {
            pairLink = null
            startUrl = null
            hubOrigin = ""
        }
        bridge.onReconnect = {
            startUrl = null
        }
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                bridge.emit("spoolbook-network", JSONObject().put("reason", "foreground"))
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            bridge.stopWatchingNetwork()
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
    LaunchedEffect(hubOrigin, startUrl) {
        if (hubOrigin.isNotEmpty() && startUrl == null) {
            val candidates = listOf(hubOrigin) + HubAddresses.all.filter { it != hubOrigin }
            val winner = HubProbe.fastest(candidates) ?: hubOrigin
            val resolved = pairLink?.let { HubAddresses.rebase(it, winner) } ?: winner
            pairLink = null
            if (winner != hubOrigin) {
                hubOrigin = winner
                HubAddresses.hubOrigin = winner
            }
            startUrl = resolved
        }
    }

    Surface(
        modifier = Modifier.fillMaxSize().safeDrawingPadding(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            when {
                hubOrigin.isNotEmpty() && startUrl == null -> {
                    Column(
                        modifier = Modifier.fillMaxSize(),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        CircularProgressIndicator()
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            "Finding your SpoolBook…",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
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
                        HubWebView(
                            bridge = bridge,
                            startUrl = startUrl!!,
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                        )
                    }
                }
                else -> {
                    PairView(
                        bridge = bridge,
                        onLink = { link, alt ->
                            val origin = HubAddresses.origin(link)
                            HubAddresses.add(listOf(origin) + alt, first = true)
                            HubAddresses.hubOrigin = origin
                            HubTrust.beginPairing()
                            pairLink = link
                            hubOrigin = origin
                            startUrl = null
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
                modifier = Modifier
                    .size(96.dp)
                    .clip(RoundedCornerShape(22.dp)),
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
                        placeholder = { Text("https://spoolbook.local/pair#…") },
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
