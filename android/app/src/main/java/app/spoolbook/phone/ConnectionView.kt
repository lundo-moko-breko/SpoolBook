package app.spoolbook.phone

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * Mirrors ios/SpoolBook/ConnectionView.swift.
 *
 * Native light/dark connection screen that replaces both the blind "open it anyway"
 * fallback and the HTML error page:
 * - Shows each address being tried with live status as results arrive.
 * - Only the very first search hides actions for up to 4 seconds; during later
 *   retries the reason, message, buttons, and open details stay in place while
 *   only the address rows and a small "Trying again…" line update.
 * - Explains the failure in one plain sentence.
 * - Never offers "connect anyway" on certificate mismatch.
 * - Reset is tappable at any time once actions are shown, with confirmation.
 */
@Composable
fun ConnectionView(
    serverName: String = "SpoolBook Hub",
    serverCount: Int = 1,
    isFinding: Boolean,
    showActions: Boolean,
    results: List<AddressProbeResult>,
    reason: ConnectionReason?,
    detailsText: String,
    nextRetryInSeconds: Int?,
    onRetry: () -> Unit,
    onOpenAddresses: () -> Unit,
    onSwitchServer: (() -> Unit)? = null,
    onOpenShoppingMode: (() -> Unit)? = null,
    onTryDemo: (() -> Unit)? = null,
    onResetConfirmed: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var showDetails by remember { mutableStateOf(false) }
    var copied by remember(detailsText) { mutableStateOf(false) }
    var confirmReset by remember { mutableStateOf(false) }

    val copy = reason?.let { ConnectionModel.copyFor(it) }
    val isCertOrRemoved = reason == ConnectionReason.CERT_MISMATCH || reason == ConnectionReason.PHONE_REMOVED
    val otherNetworkNote = reason?.let { ConnectionModel.otherNetworkCertNote(results, it) }

    Box(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 480.dp)
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Spacer(modifier = Modifier.height(8.dp))
            Image(
                painter = painterResource(R.drawable.emblem),
                contentDescription = "SpoolBook emblem",
                contentScale = ContentScale.Fit,
                modifier = Modifier.height(72.dp),
            )

            Text(
                text = copy?.title ?: if (isFinding) "Finding your SpoolBook…" else "Can't reach your SpoolBook",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            )

            if (copy != null) {
                Text(
                    text = copy.message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (reason == ConnectionReason.CERT_MISMATCH) {
                        MaterialTheme.colorScheme.error
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    textAlign = TextAlign.Center,
                )
            } else if (isFinding) {
                Text(
                    text = "Checking your saved Hub addresses…",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }

            if (otherNetworkNote != null) {
                Text(
                    text = otherNetworkNote,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }

            if (results.isNotEmpty()) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        results.forEachIndexed { index, item ->
                            AddressProbeRow(item = item)
                            if (index < results.lastIndex) {
                                HorizontalDivider(
                                    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                                )
                            }
                        }
                    }
                }
            }

            if (isFinding && copy != null) {
                Text(
                    text = "Trying again…",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else if (!isFinding && nextRetryInSeconds != null && nextRetryInSeconds > 0 && copy?.allowAutoRetry == true) {
                Text(
                    text = "Trying again automatically in ${nextRetryInSeconds}s…",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            AnimatedVisibility(visible = showActions || !isFinding) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (reason == ConnectionReason.LOCAL_NETWORK_DENIED) {
                        Button(
                            onClick = {
                                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                    data = Uri.fromParts("package", context.packageName, null)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                runCatching { context.startActivity(intent) }
                            },
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                        ) {
                            Icon(Icons.Default.Settings, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text("Open Settings")
                        }
                    }

                    if (!isCertOrRemoved) {
                        Button(
                            onClick = onRetry,
                            enabled = !isFinding,
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                        ) {
                            Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(if (isFinding) "Trying…" else "Try again")
                        }
                    } else {
                        // Never offer "connect anyway". Prompt to reset and pair again.
                        Button(
                            onClick = { confirmReset = true },
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.error,
                                contentColor = MaterialTheme.colorScheme.onError,
                            ),
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                        ) {
                            Text("Reset the connection…")
                        }
                        OutlinedButton(
                            onClick = onRetry,
                            enabled = !isFinding,
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                        ) {
                            Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(if (isFinding) "Trying…" else "Try again")
                        }
                    }

                    if (onOpenShoppingMode != null) {
                        OutlinedButton(
                            onClick = onOpenShoppingMode,
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                        ) {
                            Text("Shopping mode")
                        }
                    }

                    OutlinedButton(
                        onClick = onOpenAddresses,
                        modifier = Modifier.fillMaxWidth().height(46.dp),
                    ) {
                        Text("Addresses…")
                    }

                    if (serverCount >= 2 && onSwitchServer != null) {
                        OutlinedButton(
                            onClick = onSwitchServer,
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                        ) {
                            Text("Switch server")
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (!isCertOrRemoved) {
                            OutlinedButton(
                                onClick = { confirmReset = true },
                                modifier = Modifier.weight(1f),
                            ) {
                                Text("Reset the connection…", maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        OutlinedButton(
                            onClick = {
                                runCatching {
                                    context.startActivity(
                                        Intent(Intent.ACTION_VIEW, Uri.parse(ConnectionModel.HELP_AWAY_FROM_HOME_URL)),
                                    )
                                }
                            },
                            modifier = if (isCertOrRemoved) Modifier.fillMaxWidth() else Modifier.weight(0.6f),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.HelpOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Help")
                        }
                    }

                    if (onTryDemo != null) {
                        Spacer(modifier = Modifier.height(4.dp))
                        OutlinedButton(
                            onClick = onTryDemo,
                            modifier = Modifier.fillMaxWidth().height(46.dp),
                        ) {
                            Text("Try the demo")
                        }
                        Text(
                            text = "See SpoolBook with sample spools and a pretend printer. No server needed.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }

                    if (detailsText.isNotBlank()) {
                        TextButton(
                            onClick = { showDetails = !showDetails },
                            modifier = Modifier.align(Alignment.CenterHorizontally),
                        ) {
                            Text(if (showDetails) "Hide details" else "Show details")
                            Spacer(modifier = Modifier.width(4.dp))
                            Icon(
                                imageVector = if (showDetails) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                        }

                        AnimatedVisibility(visible = showDetails) {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = detailsText,
                                    style = MaterialTheme.typography.bodySmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(
                                            MaterialTheme.colorScheme.surfaceVariant,
                                            RoundedCornerShape(10.dp),
                                        )
                                        .padding(12.dp),
                                )
                                OutlinedButton(
                                    onClick = {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                        cm?.setPrimaryClip(ClipData.newPlainText("SpoolBook", detailsText))
                                        copied = true
                                    },
                                    modifier = Modifier.align(Alignment.End),
                                ) {
                                    Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(if (copied) "Copied" else "Copy")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset $serverName?") },
            text = {
                Text(
                    "This phone will forget “$serverName”, its saved addresses, its certificate, and its pairing key. Nothing in your SpoolBook library will change.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmReset = false
                        onResetConfirmed()
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) {
                    Text("Reset connection")
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmReset = false }) {
                    Text("Cancel")
                }
            },
        )
    }
}

@Composable
private fun AddressProbeRow(item: AddressProbeResult) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        when (item.state) {
            is AddressProbeState.Trying -> CircularProgressIndicator(
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
            )
            is AddressProbeState.Answered -> Icon(
                imageVector = Icons.Default.CheckCircle,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(18.dp),
            )
            is AddressProbeState.CertMismatch, is AddressProbeState.Removed -> Icon(
                imageVector = Icons.Default.WarningAmber,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.error,
                modifier = Modifier.size(18.dp),
            )
            else -> Icon(
                imageVector = Icons.Default.ErrorOutline,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }

        Text(
            text = ConnectionModel.displayAddress(item.address),
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )

        Text(
            text = item.state.shortLabel(),
            style = MaterialTheme.typography.labelMedium,
            color = when (item.state) {
                is AddressProbeState.Answered -> MaterialTheme.colorScheme.primary
                is AddressProbeState.CertMismatch, is AddressProbeState.Removed -> MaterialTheme.colorScheme.error
                else -> MaterialTheme.colorScheme.onSurfaceVariant
            },
            maxLines = 1,
        )
    }
}

/** Slim bar shown at the top of a loaded Hub page when connectivity drops temporarily. */
@Composable
fun ReconnectingBar(
    visible: Boolean,
    modifier: Modifier = Modifier,
) {
    AnimatedVisibility(visible = visible, modifier = modifier) {
        Surface(
            color = MaterialTheme.colorScheme.secondaryContainer,
            contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.onSecondaryContainer,
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = "Reconnecting…",
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
    }
}
