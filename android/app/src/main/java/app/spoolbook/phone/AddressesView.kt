package app.spoolbook.phone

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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Mirrors ios/SpoolBook/AddressesView.swift.
 *
 * Native screen listing the active Hub's saved addresses with:
 * - Kind badge (Name, Home network, Tailscale)
 * - Live status ("Answers now" or the reason it doesn't)
 * - Active / in-use indicator
 * - Reorder (move up / down; first address gets a 700 ms head start)
 * - Add address (strictly validated and verified against the pinned CA before saving)
 * - Remove address (remembered so `/api/hub` never brings it back)
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddressesView(
    bridge: Bridge,
    activeOrigin: String?,
    onAddressesChanged: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    var addresses by remember { mutableStateOf(HubAddresses.all) }
    var statuses by remember {
        mutableStateOf(addresses.associateWith<String, AddressProbeState> { AddressProbeState.Trying })
    }
    var refreshTick by remember { mutableIntStateOf(0) }
    var isRefreshing by remember { mutableStateOf(false) }

    var draft by remember { mutableStateOf("") }
    var isCheckingNew by remember { mutableStateOf(false) }
    var addError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(refreshTick) {
        val current = HubAddresses.all
        addresses = current
        statuses = current.associateWith { AddressProbeState.Trying }
        isRefreshing = true
        HubProbe.probeStatuses(
            bases = current,
            token = TokenStore.read(),
            isOffline = bridge.checkOfflineNow(),
            timeoutSeconds = 4,
            onUpdate = { res ->
                statuses = statuses + (res.address to res.state)
            },
        )
        isRefreshing = false
    }

    fun moveItem(fromIndex: Int, toIndex: Int) {
        HubAddresses.move(fromIndex, toIndex)
        addresses = HubAddresses.all
        onAddressesChanged()
    }

    fun removeItem(origin: String) {
        if (addresses.size <= 1) return
        HubAddresses.remove(origin)
        addresses = HubAddresses.all
        statuses = statuses - origin
        onAddressesChanged()
    }

    fun tryAddAddress() {
        addError = null
        if (!HubTrust.hasPinnedCA()) {
            addError = "Pair with a Hub first before adding addresses."
            return
        }
        val normalized = ConnectionModel.validateUserAddress(draft).getOrElse { err ->
            addError = err.message ?: "Invalid address."
            return
        }
        if (addresses.any { it.equals(normalized, ignoreCase = true) }) {
            addError = "That address is already in the list."
            return
        }
        isCheckingNew = true
        scope.launch {
            val res = HubProbe.probeSingle(
                base = normalized,
                token = TokenStore.read(),
                timeoutSeconds = 5,
            )
            isCheckingNew = false
            when (res.state) {
                is AddressProbeState.Answered -> {
                    HubAddresses.addManual(normalized).fold(
                        onSuccess = { saved ->
                            draft = ""
                            addresses = HubAddresses.all
                            statuses = statuses + (saved to res.state)
                            onAddressesChanged()
                        },
                        onFailure = { err ->
                            addError = err.message ?: "Couldn't save address."
                        },
                    )
                }
                is AddressProbeState.CertMismatch -> {
                    addError = "Refused: that address doesn't use your Hub's certificate."
                }
                else -> {
                    addError = "Couldn't verify that address (${res.state.shortLabel()}). Only addresses that answer with your Hub's certificate can be saved."
                }
            }
        }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = { Text("Addresses") },
                actions = {
                    IconButton(
                        onClick = { refreshTick++ },
                        enabled = !isRefreshing,
                    ) {
                        Icon(Icons.Default.Refresh, contentDescription = "Check addresses")
                    }
                    TextButton(onClick = onDismiss) {
                        Text("Done")
                    }
                },
            )
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 520.dp)
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(
                    text = "SpoolBook tries these addresses to reach your Hub. The first address gets a short head start so it wins when it works.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        if (addresses.isEmpty()) {
                            Text(
                                text = "No saved addresses.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(16.dp),
                            )
                        } else {
                            addresses.forEachIndexed { index, addr ->
                                val state = statuses[addr] ?: AddressProbeState.Trying
                                val kind = ConnectionModel.classifyAddressKind(addr)
                                val isActive = !activeOrigin.isNullOrBlank() &&
                                    activeOrigin.equals(addr, ignoreCase = true)
                                AddressManageRow(
                                    address = addr,
                                    kind = kind,
                                    state = state,
                                    isActive = isActive,
                                    isFirst = index == 0,
                                    canMoveUp = index > 0,
                                    canMoveDown = index < addresses.lastIndex,
                                    canRemove = addresses.size > 1,
                                    onMoveUp = { moveItem(index, index - 1) },
                                    onMoveDown = { moveItem(index, index + 1) },
                                    onRemove = { removeItem(addr) },
                                )
                                if (index < addresses.lastIndex) {
                                    HorizontalDivider(
                                        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                                    )
                                }
                            }
                        }
                    }
                }

                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "Add an address",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "Enter a host name or IP address (for example a Tailscale name or IP). SpoolBook checks that it uses your Hub's certificate before saving it.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = draft,
                            onValueChange = {
                                draft = it
                                addError = null
                            },
                            placeholder = { Text("my-mac.tailnet.ts.net or 100.64.0.10:7130") },
                            singleLine = true,
                            enabled = !isCheckingNew,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Uri,
                                autoCorrectEnabled = false,
                            ),
                            modifier = Modifier.weight(1f),
                        )
                        Button(
                            onClick = { tryAddAddress() },
                            enabled = !isCheckingNew && draft.isNotBlank(),
                        ) {
                            if (isCheckingNew) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(16.dp),
                                    strokeWidth = 2.dp,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                )
                            } else {
                                Text("Add")
                            }
                        }
                    }
                    addError?.let { err ->
                        Text(
                            text = err,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))
            }
        }
    }
}

@Composable
private fun AddressManageRow(
    address: String,
    kind: AddressKind,
    state: AddressProbeState,
    isActive: Boolean,
    isFirst: Boolean,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    canRemove: Boolean,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onRemove: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            when (state) {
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

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = ConnectionModel.displayAddress(address),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = if (isFirst || isActive) FontWeight.SemiBold else FontWeight.Normal,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = kind.label,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = "·",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = state.addressesStatusLabel(),
                        style = MaterialTheme.typography.labelSmall,
                        color = when (state) {
                            is AddressProbeState.Answered -> MaterialTheme.colorScheme.primary
                            is AddressProbeState.CertMismatch, is AddressProbeState.Removed -> MaterialTheme.colorScheme.error
                            else -> MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                    if (isActive) {
                        Text(
                            text = "· In use",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    } else if (isFirst) {
                        Text(
                            text = "· Tried first",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onMoveUp, enabled = canMoveUp, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Default.ArrowUpward, contentDescription = "Move up", modifier = Modifier.size(18.dp))
                }
                IconButton(onClick = onMoveDown, enabled = canMoveDown, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Default.ArrowDownward, contentDescription = "Move down", modifier = Modifier.size(18.dp))
                }
                IconButton(onClick = onRemove, enabled = canRemove, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Default.DeleteOutline, contentDescription = "Remove", modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}
