package app.spoolbook.phone

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircleOutline
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.RemoveCircleOutline
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Troubleshoot
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat

/**
 * Mirrors ios/SpoolBook/ConnectionPanelView.swift.
 * High-level state shown by the native connection pill button and panel.
 */
enum class ConnectionButtonState(val label: String) {
    CONNECTED("Connected"),
    CHECKING("Checking…"),
    OFFLINE("Offline");

    fun color(): Color = when (this) {
        CONNECTED -> Color(0xFF2E7D32)
        CHECKING -> Color(0xFF757575)
        OFFLINE -> Color(0xFFC62828)
    }
}

/** Top-right native connection pill button (full pill on connection screen; compact 44dp button over Hub page). */
@Composable
fun ConnectionButton(
    state: ConnectionButtonState,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
) {
    val dotColor = state.color()
    if (compact) {
        // The page keeps exactly 44 free, so this never grows. Filled when connected, a ring when
        // not (never color alone); the bar above the page says the rest in words.
        Box(
            modifier = modifier
                .size(44.dp)
                .clickable(onClickLabel = "Connection: ${state.label}", onClick = onClick)
                .semantics { contentDescription = "Connection: ${state.label}" },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                modifier = if (state == ConnectionButtonState.CONNECTED) {
                    Modifier.size(10.dp).background(dotColor, CircleShape)
                } else {
                    Modifier.size(14.dp).border(3.dp, dotColor, CircleShape)
                },
            )
        }
        return
    }
    Surface(
        onClick = onClick,
        modifier = modifier,
        shape = RoundedCornerShape(50),
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.94f),
        shadowElevation = 3.dp,
        border = BorderStroke(1.dp, dotColor.copy(alpha = 0.45f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .background(dotColor, CircleShape),
            )
            Text(
                text = state.label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
            )
        }
    }
}

private enum class StepStatus { PASS, FAIL, SKIPPED }

private data class TroubleshootStep(
    val id: String,
    val title: String,
    val status: StepStatus,
    val detail: String,
    val fix: String?,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectionPanelView(
    bridge: Bridge,
    activeServer: ServerRecord?,
    servers: List<ServerRecord>,
    buttonState: ConnectionButtonState,
    activeOrigin: String?,
    lastHeardAtMs: Long?,
    pageLoaded: Boolean,
    probeResults: List<AddressProbeResult>,
    onCheckNow: () -> Unit,
    onReconnect: () -> Unit,
    onSwitchServer: (String) -> Unit,
    onAddServer: () -> Unit,
    onRenameServer: (String, String) -> Unit,
    onRemoveServer: (String) -> Unit,
    onOpenAddresses: () -> Unit,
    onResetConfirmed: () -> Unit,
    offlineMeta: ShoppingOfflineMeta? = null,
    onOpenShoppingMode: (() -> Unit)? = null,
    onSetOfflineEnabled: ((Boolean) -> Unit)? = null,
    onRemoveOfflineData: (() -> Unit)? = null,
    onTryDemo: (() -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var showTroubleshoot by remember { mutableStateOf(false) }
    var copiedReport by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<ServerRecord?>(null) }
    var renameDraft by remember { mutableStateOf("") }
    var removeTarget by remember { mutableStateOf<ServerRecord?>(null) }
    var confirmReset by remember { mutableStateOf(false) }
    var confirmRemoveOffline by remember { mutableStateOf(false) }

    val serverName = ServerStore.displayName(activeServer)
    val totalAddressCount = servers.sumOf { it.addresses.size }
    val appVersion = remember {
        runCatching {
            val pi = context.packageManager.getPackageInfo(context.packageName, 0)
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pi.longVersionCode else @Suppress("DEPRECATION") pi.versionCode.toLong()
            "${pi.versionName ?: "—"} ($code)"
        }.getOrDefault("—")
    }
    val localNetworkStatus = if (LocalNetwork.isDenied(context)) "Off" else "Allowed"
    val cameraAsked = remember {
        context.getSharedPreferences("spoolbook_prefs", Context.MODE_PRIVATE)
            .getBoolean("camera_permission_asked", false)
    }
    val cameraStatus = when {
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> "Allowed"
        !cameraAsked -> "Not allowed yet"
        else -> "Off"
    }
    val notificationsStatus = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            "Allowed"
        } else {
            "Off"
        }
    } else {
        "Allowed"
    }
    val lastHeardText = formatLastHeard(lastHeardAtMs)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "Connection",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                )
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Default.Close, contentDescription = "Done")
                }
            }

            // 1. Active server status + Check now / Reconnect
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            imageVector = when (buttonState) {
                                ConnectionButtonState.CONNECTED -> Icons.Default.CheckCircle
                                ConnectionButtonState.CHECKING -> Icons.Default.RadioButtonUnchecked
                                ConnectionButtonState.OFFLINE -> Icons.Default.WarningAmber
                            },
                            contentDescription = null,
                            tint = buttonState.color(),
                        )
                        Column {
                            Text(serverName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                            Text(buttonState.label, style = MaterialTheme.typography.labelMedium, color = buttonState.color())
                        }
                    }
                    if (!activeOrigin.isNullOrBlank()) {
                        Text(
                            text = "Address in use: ${ConnectionModel.displayAddress(activeOrigin)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        text = "Last heard from: $lastHeardText",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (onOpenShoppingMode != null) {
                        OutlinedButton(
                            onClick = {
                                onDismiss()
                                onOpenShoppingMode()
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Shopping mode")
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = onCheckNow,
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Check now")
                        }
                        Button(
                            onClick = {
                                onDismiss()
                                onReconnect()
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.Default.Bolt, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Reconnect")
                        }
                    }
                }
            }

            // 2. Servers (switch, add, rename, remove)
            Text("Servers", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    servers.forEachIndexed { index, rec ->
                        val isActive = rec.id == activeServer?.id
                        var menuOpen by remember(rec.id) { mutableStateOf(false) }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    if (!isActive) {
                                        onDismiss()
                                        onSwitchServer(rec.id)
                                    }
                                }
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = if (isActive) Icons.Default.CheckCircle else Icons.Default.RadioButtonUnchecked,
                                contentDescription = null,
                                tint = if (isActive) Color(0xFF2E7D32) else MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(modifier = Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = ServerStore.displayName(rec),
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                rec.addresses.firstOrNull()?.let { addr ->
                                    Text(
                                        text = ConnectionModel.displayAddress(addr),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            Box {
                                IconButton(onClick = { menuOpen = true }) {
                                    Icon(Icons.Default.MoreVert, contentDescription = "Server options")
                                }
                                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                                    DropdownMenuItem(
                                        text = { Text("Rename") },
                                        leadingIcon = { Icon(Icons.Default.Edit, contentDescription = null) },
                                        onClick = {
                                            menuOpen = false
                                            renameDraft = rec.name
                                            renameTarget = rec
                                        },
                                    )
                                    DropdownMenuItem(
                                        text = { Text("Remove", color = MaterialTheme.colorScheme.error) },
                                        leadingIcon = {
                                            Icon(Icons.Default.DeleteOutline, contentDescription = null, tint = MaterialTheme.colorScheme.error)
                                        },
                                        onClick = {
                                            menuOpen = false
                                            removeTarget = rec
                                        },
                                    )
                                }
                            }
                        }
                        if (index < servers.lastIndex) {
                            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                    TextButton(
                        onClick = {
                            onDismiss()
                            onAddServer()
                        },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp),
                    ) {
                        Icon(Icons.Default.AddCircleOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(8.dp))
                        Text("Add a server…")
                    }
                }
            }

            // 3. Addresses & Troubleshoot
            Text("Diagnostics", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedButton(
                onClick = {
                    onDismiss()
                    onOpenAddresses()
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(Icons.AutoMirrored.Filled.List, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(8.dp))
                Text("Addresses…")
            }

            val steps = remember(bridge.isOffline, localNetworkStatus, probeResults, pageLoaded, buttonState) {
                buildTroubleshootSteps(
                    isOffline = bridge.isOffline,
                    localNetworkAllowed = localNetworkStatus == "Allowed",
                    probeResults = probeResults,
                    pageLoaded = pageLoaded,
                    connected = buttonState == ConnectionButtonState.CONNECTED,
                )
            }

            OutlinedButton(
                onClick = { showTroubleshoot = !showTroubleshoot },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(Icons.Default.Troubleshoot, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(8.dp))
                Text("Troubleshoot")
                Spacer(modifier = Modifier.weight(1f))
                Icon(
                    imageVector = if (showTroubleshoot) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = null,
                )
            }

            AnimatedVisibility(visible = showTroubleshoot) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        steps.forEach { step ->
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.Top,
                            ) {
                                Icon(
                                    imageVector = when (step.status) {
                                        StepStatus.PASS -> Icons.Default.CheckCircle
                                        StepStatus.FAIL -> Icons.Default.ErrorOutline
                                        StepStatus.SKIPPED -> Icons.Default.RemoveCircleOutline
                                    },
                                    contentDescription = null,
                                    tint = when (step.status) {
                                        StepStatus.PASS -> Color(0xFF2E7D32)
                                        StepStatus.FAIL -> MaterialTheme.colorScheme.error
                                        StepStatus.SKIPPED -> MaterialTheme.colorScheme.onSurfaceVariant
                                    },
                                    modifier = Modifier.size(18.dp).padding(top = 2.dp),
                                )
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(step.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                    Text(step.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    step.fix?.let { fix ->
                                        Text(fix, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface)
                                    }
                                }
                            }
                        }
                        OutlinedButton(
                            onClick = {
                                val report = formatReport(
                                    appVersion = appVersion,
                                    serverName = serverName,
                                    state = buttonState.label,
                                    activeOrigin = activeOrigin,
                                    lastHeard = lastHeardText,
                                    serverCount = servers.size,
                                    addressCount = totalAddressCount,
                                    localNet = localNetworkStatus,
                                    camera = cameraStatus,
                                    notifications = notificationsStatus,
                                    steps = steps,
                                )
                                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                cm?.setPrimaryClip(ClipData.newPlainText("SpoolBook Diagnostics", report))
                                copiedReport = true
                            },
                            modifier = Modifier.align(Alignment.End),
                        ) {
                            Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(if (copiedReport) "Report copied" else "Copy report")
                        }
                    }
                }
            }

            // 4. Phone settings & counts
            Text("Phone settings", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    SettingRow("Local Network", localNetworkStatus)
                    SettingRow("Camera", cameraStatus)
                    SettingRow("Notifications", notificationsStatus)
                    SettingRow("App version", appVersion)
                    SettingRow("Stored servers", servers.size.toString())
                    SettingRow("Stored addresses", totalAddressCount.toString())
                    if (activeServer != null && offlineMeta != null) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                "Offline Shopping copy",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Switch(
                                checked = offlineMeta.enabled,
                                onCheckedChange = { enabled -> onSetOfflineEnabled?.invoke(enabled) },
                            )
                        }
                        if (offlineMeta.hasCopy) {
                            SettingRow("Offline copy size", formatOfflineBytes(offlineMeta.sizeBytes))
                            offlineMeta.savedAt?.let { savedAt ->
                                SettingRow("Offline copy saved", formatOfflineSavedAt(savedAt))
                            }
                        } else {
                            SettingRow("Offline copy", if (offlineMeta.enabled) "Not saved yet" else "Off")
                        }
                        if (offlineMeta.queueError) {
                            SettingRow("Waiting offline edits", "Could not read")
                        } else if (offlineMeta.pendingCount > 0) {
                            SettingRow("Waiting offline edits", offlineMeta.pendingCount.toString())
                        }
                        if (offlineMeta.hasCopy || offlineMeta.pendingCount > 0 || offlineMeta.queueError) {
                            TextButton(
                                onClick = { confirmRemoveOffline = true },
                                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                                modifier = Modifier.align(Alignment.End),
                            ) {
                                Text("Remove from this phone")
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    OutlinedButton(
                        onClick = {
                            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                data = Uri.fromParts("package", context.packageName, null)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            runCatching { context.startActivity(intent) }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.Default.Settings, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Open Settings")
                    }
                }
            }

            // 5. Reset (red, names active server)
            if (activeServer != null) {
                Button(
                    onClick = { confirmReset = true },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.error,
                        contentColor = MaterialTheme.colorScheme.onError,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Default.DeleteOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Reset the connection…")
                }
                Text(
                    text = "Forgets \u201C$serverName\u201D on this phone only. Other servers and your SpoolBook library are not affected.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            // 6. Try the demo (hidden when demo assets are not bundled)
            if (onTryDemo != null) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                OutlinedButton(
                    onClick = {
                        onDismiss()
                        onTryDemo()
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Try the demo")
                }
                Text(
                    text = "See SpoolBook with sample spools and a pretend printer. No server needed.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            // 7. Privacy policy (last row; both stores want it inside the app)
            PrivacyPolicyLink(modifier = Modifier.align(Alignment.CenterHorizontally))
        }
    }

    renameTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            title = { Text("Rename server") },
            text = {
                OutlinedTextField(
                    value = renameDraft,
                    onValueChange = { renameDraft = it },
                    label = { Text("Server name") },
                    singleLine = true,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    onRenameServer(target.id, renameDraft)
                    renameTarget = null
                }) { Text("Save") }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) { Text("Cancel") }
            },
        )
    }

    removeTarget?.let { target ->
        val name = ServerStore.displayName(target)
        val targetOffline = remember(target.id) { bridge.shoppingOfflineStore.meta(target.id) }
        val pendingText = when {
            targetOffline.queueError -> " Waiting offline edits for this server could not be read and will also be deleted."
            targetOffline.pendingCount > 0 -> " ${targetOffline.pendingCount} waiting offline edit(s) that have not been saved to your computer yet will also be deleted."
            else -> ""
        }
        AlertDialog(
            onDismissRequest = { removeTarget = null },
            title = { Text("Remove server?") },
            text = { Text("This phone will forget \u201C$name\u201D, its saved addresses, its certificate, and its pairing key.$pendingText") },
            confirmButton = {
                TextButton(
                    onClick = {
                        onRemoveServer(target.id)
                        removeTarget = null
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) { Text("Remove") }
            },
            dismissButton = {
                TextButton(onClick = { removeTarget = null }) { Text("Cancel") }
            },
        )
    }

    if (confirmRemoveOffline && offlineMeta != null) {
        val pendingText = when {
            offlineMeta.queueError -> " Waiting offline edits could not be read and will also be deleted."
            offlineMeta.pendingCount > 0 -> " This will also delete ${offlineMeta.pendingCount} waiting offline edit(s) that have not been saved to your computer yet."
            else -> ""
        }
        AlertDialog(
            onDismissRequest = { confirmRemoveOffline = false },
            title = { Text("Remove offline Shopping copy?") },
            text = { Text("Removes the saved offline Shopping list for “$serverName” from this phone and turns offline Shopping off.$pendingText") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemoveOffline = false
                        onRemoveOfflineData?.invoke()
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) { Text("Remove") }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemoveOffline = false }) { Text("Cancel") }
            },
        )
    }

    if (confirmReset) {
        val pendingText = when {
            offlineMeta?.queueError == true -> " Waiting offline edits could not be read and will also be deleted."
            (offlineMeta?.pendingCount ?: 0) > 0 -> " ${offlineMeta!!.pendingCount} waiting offline edit(s) that have not been saved to your computer yet will also be deleted."
            else -> ""
        }
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset $serverName?") },
            text = { Text("This phone will forget \u201C$serverName\u201D, its saved addresses, its certificate, and its pairing key.$pendingText Nothing in your SpoolBook library will change.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmReset = false
                        onDismiss()
                        onResetConfirmed()
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                ) { Text("Reset connection") }
            },
            dismissButton = {
                TextButton(onClick = { confirmReset = false }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun SettingRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
    }
}

private fun formatOfflineBytes(bytes: Long): String = when {
    bytes < 1024L -> "$bytes B"
    bytes < 1024L * 1024L -> "${bytes / 1024L} KB"
    else -> String.format("%.1f MB", bytes / (1024.0 * 1024.0))
}

private fun formatOfflineSavedAt(iso: String): String {
    val instant = runCatching { java.time.Instant.parse(iso) }.getOrNull() ?: return "Recently"
    val zone = java.time.ZoneId.systemDefault()
    val saved = instant.atZone(zone)
    val now = java.time.ZonedDateTime.now(zone)
    val timeText = saved.format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
    return if (saved.toLocalDate() == now.toLocalDate()) {
        "today $timeText"
    } else if (saved.toLocalDate() == now.toLocalDate().minusDays(1)) {
        "yesterday $timeText"
    } else {
        saved.format(java.time.format.DateTimeFormatter.ofPattern("MMM d HH:mm"))
    }
}

private fun formatLastHeard(lastHeardAtMs: Long?): String {
    if (lastHeardAtMs == null) return "Never"
    val sec = ((System.currentTimeMillis() - lastHeardAtMs) / 1000L).coerceAtLeast(0L)
    return when {
        sec < 20 -> "Just now"
        sec < 90 -> "${sec} s ago"
        else -> "${sec / 60} min ago"
    }
}

private fun buildTroubleshootSteps(
    isOffline: Boolean,
    localNetworkAllowed: Boolean,
    probeResults: List<AddressProbeResult>,
    pageLoaded: Boolean,
    connected: Boolean,
): List<TroubleshootStep> {
    var failed = false
    fun next(id: String, title: String, ok: Boolean, detail: String, fix: String): TroubleshootStep {
        if (failed) {
            return TroubleshootStep(id, title, StepStatus.SKIPPED, "Skipped until the earlier step passes.", null)
        }
        return if (!ok) {
            failed = true
            TroubleshootStep(id, title, StepStatus.FAIL, detail, fix)
        } else {
            TroubleshootStep(id, title, StepStatus.PASS, detail, null)
        }
    }

    val hasNetwork = !isOffline
    val anyDns = probeResults.any { it.state is AddressProbeState.DnsNotFound }
    val anyAnswered = pageLoaded || probeResults.any { it.state is AddressProbeState.Answered }
    val anyCertMismatch = probeResults.any { it.state is AddressProbeState.CertMismatch }
    val anyRemoved = probeResults.any { it.state is AddressProbeState.Removed }

    return listOf(
        next(
            "net",
            "Network on",
            hasNetwork,
            if (hasNetwork) "Connected to a network." else "No active Wi-Fi, cellular, or VPN connection.",
            "Turn on Wi-Fi or cellular data and try again.",
        ),
        next(
            "local",
            "Local Network allowed",
            localNetworkAllowed,
            if (localNetworkAllowed) "Allowed in Android Settings." else "Local Network permission is turned off.",
            "Tap Open Settings and allow Local Network access for SpoolBook.",
        ),
        next(
            "dns",
            "Name found",
            !(anyDns && !anyAnswered),
            if (anyDns && !anyAnswered) "Couldn't look up the Hub's address name." else "Address name resolved.",
            "Check that this phone is on the same Wi-Fi as your Hub (or connected via VPN/Tailscale).",
        ),
        next(
            "answer",
            "Address answers",
            anyAnswered || anyCertMismatch || anyRemoved,
            if (anyAnswered) "Hub replied to check." else "None of the saved addresses answered.",
            "Make sure SpoolBook is running on your computer and sharing is turned on.",
        ),
        next(
            "cert",
            "Certificate is the paired one",
            !anyCertMismatch,
            if (anyCertMismatch) "A server answered with a different certificate." else "Certificate matches the paired Hub.",
            "If you reinstalled or moved your Hub, reset the connection and pair again.",
        ),
        next(
            "paired",
            "Phone is still paired",
            !anyRemoved,
            if (anyRemoved) "This phone was removed from the Hub's Devices list." else "Pairing is active.",
            "Open SpoolBook on your computer and pair this phone again.",
        ),
        next(
            "page",
            "Page loads",
            pageLoaded || connected,
            if (pageLoaded || connected) "Hub web page loaded." else "Page is not loaded yet.",
            "Tap Reconnect to reload the Hub page.",
        ),
    )
}

/** Plain-text diagnostics report with zero pairing tokens. */
private fun formatReport(
    appVersion: String,
    serverName: String,
    state: String,
    activeOrigin: String?,
    lastHeard: String,
    serverCount: Int,
    addressCount: Int,
    localNet: String,
    camera: String,
    notifications: String,
    steps: List<TroubleshootStep>,
): String = buildString {
    appendLine("SpoolBook Android Diagnostics")
    appendLine("App: $appVersion")
    appendLine("Server: $serverName")
    appendLine("State: $state")
    if (!activeOrigin.isNullOrBlank()) {
        appendLine("Address in use: ${ConnectionModel.displayAddress(activeOrigin)}")
    }
    appendLine("Last heard: $lastHeard")
    appendLine("Servers stored: $serverCount, Addresses stored: $addressCount")
    appendLine("Permissions: Local Network=$localNet, Camera=$camera, Notifications=$notifications")
    appendLine()
    appendLine("Checks:")
    steps.forEach { step ->
        val tag = when (step.status) {
            StepStatus.PASS -> "[PASS]"
            StepStatus.FAIL -> "[FAIL]"
            StepStatus.SKIPPED -> "[SKIP]"
        }
        appendLine("$tag ${step.title} - ${step.detail}")
        step.fix?.let { appendLine("  Next: $it") }
    }
}.trimEnd()

/** Opens the privacy policy in the phone's browser. */
@Composable
internal fun PrivacyPolicyLink(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    TextButton(
        onClick = {
            runCatching {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(ConnectionModel.PRIVACY_POLICY_URL)))
            }
        },
        modifier = modifier,
    ) {
        Text("Privacy policy")
    }
}
