import AVFoundation
import SwiftUI
import UIKit
import UserNotifications

/// High-level state shown by the native connection pill button and panel.
enum ConnectionButtonState: Equatable {
    case connected
    case checking
    case offline

    var label: String {
        switch self {
        case .connected: return "Connected"
        case .checking: return "Checking…"
        case .offline: return "Offline"
        }
    }

    var symbol: String {
        switch self {
        case .connected: return "checkmark.circle.fill"
        case .checking: return "circle.dotted"
        case .offline: return "exclamationmark.triangle.fill"
        }
    }

    var color: Color {
        switch self {
        case .connected: return .green
        case .checking: return .secondary
        case .offline: return .red
        }
    }
}

/// Top-right native connection pill button (full pill on connection screen; compact 44pt button over Hub page).
struct ConnectionButton: View {
    let state: ConnectionButtonState
    var compact: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            if compact {
                // The page keeps exactly 44 free, so this never grows. Filled when connected, a ring
                // when not (never color alone); the bar above the page says the rest in words.
                Group {
                    if state == .connected {
                        Circle().fill(state.color).frame(width: 10, height: 10)
                    } else {
                        Circle().strokeBorder(state.color, lineWidth: 3).frame(width: 14, height: 14)
                    }
                }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            } else {
                HStack(spacing: 6) {
                    Circle()
                        .fill(state.color)
                        .frame(width: 8, height: 8)
                    Text(state.label)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(.regularMaterial, in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(state.color.opacity(0.45), lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.12), radius: 4, y: 1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Connection: \(state.label)")
        .accessibilityHint("Opens connection status, servers, and troubleshooting")
    }
}

/// One step in the read-only step-by-step Troubleshoot report.
struct TroubleshootStep: Identifiable {
    enum Status { case pass, fail, skipped }
    let id: String
    let title: String
    let status: Status
    let detail: String
    let fix: String?
}

/// Native connection panel sheet opened by tapping the top-right connection pill button.
/// Contains: server status + Check now / Reconnect, Servers list (switch, add, rename, remove),
/// Addresses…, step-by-step Troubleshoot + Copy report (no token), Phone settings + counts,
/// and Reset the connection… (last, red, names active server).
struct ConnectionPanelView: View {
    @EnvironmentObject var bridge: Bridge
    let activeServer: ServerRecord?
    let servers: [ServerRecord]
    let buttonState: ConnectionButtonState
    let activeOrigin: String?
    let lastHeardAt: Date?
    let pageLoaded: Bool
    let probeResults: [AddressProbeResult]
    let onCheckNow: () -> Void
    let onReconnect: () -> Void
    let onSwitchServer: (String) -> Void
    let onAddServer: () -> Void
    let onRenameServer: (String, String) -> Void
    let onRemoveServer: (String) -> Void
    let onOpenAddresses: () -> Void
    let onResetConfirmed: () -> Void
    var offlineMeta: ShoppingOfflineMeta? = nil
    var onOpenShoppingMode: (() -> Void)? = nil
    var onSetOfflineEnabled: ((Bool) -> Void)? = nil
    var onRemoveOfflineData: (() -> Void)? = nil
    var onTryDemo: (() -> Void)? = nil
    let onDismiss: () -> Void

    @State private var showTroubleshoot = false
    @State private var copiedReport = false
    @State private var renameTarget: ServerRecord?
    @State private var renameDraft = ""
    @State private var removeTarget: ServerRecord?
    @State private var confirmReset = false
    @State private var confirmRemoveOffline = false
    @State private var notificationsStatus = "Checking…"

    private var serverName: String {
        ServerStore.displayName(for: activeServer)
    }

    private var appVersion: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "—"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String
        return b.map { "\($0)" }.map { "\(v) (\($0))" } ?? v
    }

    private var totalAddressCount: Int {
        servers.reduce(0) { $0 + $1.addresses.count }
    }

    private var cameraStatus: String {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return "Allowed"
        case .denied, .restricted: return "Off"
        case .notDetermined: return "Not asked"
        @unknown default: return "Unknown"
        }
    }

    private var localNetworkStatus: String {
        bridge.localNetwork.denied ? "Off" : "Allowed"
    }

    private func formatOfflineBytes(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        if bytes < 1024 * 1024 { return "\(bytes / 1024) KB" }
        return String(format: "%.1f MB", Double(bytes) / (1024.0 * 1024.0))
    }

    private func formatOfflineSavedAt(_ iso: String) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = parser.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        guard let date else { return "Recently" }
        let cal = Calendar.current
        let timeFmt = DateFormatter()
        timeFmt.dateFormat = "HH:mm"
        let timeText = timeFmt.string(from: date)
        if cal.isDateInToday(date) {
            return "today \(timeText)"
        }
        if cal.isDateInYesterday(date) {
            return "yesterday \(timeText)"
        }
        let dayFmt = DateFormatter()
        dayFmt.dateFormat = "MMM d HH:mm"
        return dayFmt.string(from: date)
    }

    private var lastHeardText: String {
        guard let lastHeardAt else { return "Never" }
        let sec = max(0, Int(Date().timeIntervalSince(lastHeardAt)))
        if sec < 20 { return "Just now" }
        if sec < 90 { return "\(sec) s ago" }
        return "\(sec / 60) min ago"
    }

    var body: some View {
        NavigationStack {
            List {
                // 1. Active server status + Check now / Reconnect
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: buttonState.symbol)
                            .foregroundStyle(buttonState.color)
                            .font(.title3)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(serverName)
                                .font(.headline)
                            Text(buttonState.label)
                                .font(.subheadline)
                                .foregroundStyle(buttonState.color)
                        }
                    }
                    .padding(.vertical, 2)

                    if let origin = activeOrigin, !origin.isEmpty {
                        LabeledContent("Address in use", value: ConnectionModel.displayAddress(origin))
                    }
                    LabeledContent("Last heard from", value: lastHeardText)

                    if let onOpenShoppingMode {
                        Button {
                            onDismiss()
                            onOpenShoppingMode()
                        } label: {
                            Label("Shopping mode", systemImage: "cart")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                    }

                    HStack(spacing: 10) {
                        Button(action: onCheckNow) {
                            Label("Check now", systemImage: "arrow.clockwise")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)

                        Button(action: {
                            onDismiss()
                            onReconnect()
                        }) {
                            Label("Reconnect", systemImage: "bolt.horizontal")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                    }
                    .padding(.vertical, 4)
                } header: {
                    Text("Connection")
                }

                // 2. Servers (switch, add, rename, remove)
                Section {
                    ForEach(servers) { rec in
                        let isActive = rec.id == activeServer?.id
                        HStack(spacing: 10) {
                            Button {
                                if !isActive {
                                    onDismiss()
                                    onSwitchServer(rec.id)
                                }
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: isActive ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(isActive ? .green : .secondary)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(ServerStore.displayName(for: rec))
                                            .foregroundStyle(.primary)
                                            .lineLimit(1)
                                        if let first = rec.addresses.first {
                                            Text(ConnectionModel.displayAddress(first))
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                    Spacer()
                                }
                            }
                            .buttonStyle(.plain)

                            Menu {
                                Button {
                                    renameDraft = rec.name
                                    renameTarget = rec
                                } label: {
                                    Label("Rename", systemImage: "pencil")
                                }
                                Button(role: .destructive) {
                                    removeTarget = rec
                                } label: {
                                    Label("Remove", systemImage: "trash")
                                }
                            } label: {
                                Image(systemName: "ellipsis.circle")
                                    .foregroundStyle(.secondary)
                                    .frame(width: 32, height: 32)
                            }
                        }
                    }

                    Button {
                        onDismiss()
                        onAddServer()
                    } label: {
                        Label("Add a server…", systemImage: "plus.circle")
                    }
                } header: {
                    Text("Servers")
                }

                // 3. Addresses & Troubleshoot
                Section {
                    Button {
                        onDismiss()
                        onOpenAddresses()
                    } label: {
                        Label("Addresses…", systemImage: "list.bullet")
                    }

                    DisclosureGroup(isExpanded: $showTroubleshoot) {
                        let steps = buildTroubleshootSteps()
                        ForEach(steps) { step in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 8) {
                                    Image(systemName: step.status == .pass ? "checkmark.circle.fill" : (step.status == .fail ? "xmark.circle.fill" : "minus.circle"))
                                        .foregroundStyle(step.status == .pass ? .green : (step.status == .fail ? .red : .secondary))
                                    Text(step.title)
                                        .font(.subheadline.weight(.medium))
                                }
                                if !step.detail.isEmpty {
                                    Text(step.detail)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                if let fix = step.fix {
                                    Text(fix)
                                        .font(.caption)
                                        .foregroundStyle(.primary)
                                }
                            }
                            .padding(.vertical, 2)
                        }

                        Button {
                            UIPasteboard.general.string = formatReport(steps: steps)
                            copiedReport = true
                        } label: {
                            Label(copiedReport ? "Report copied" : "Copy report", systemImage: "doc.on.doc")
                        }
                    } label: {
                        Label("Troubleshoot", systemImage: "stethoscope")
                    }
                } header: {
                    Text("Diagnostics")
                }

                // 4. Phone settings & app info
                Section {
                    LabeledContent("Local Network", value: localNetworkStatus)
                    LabeledContent("Camera", value: cameraStatus)
                    LabeledContent("Notifications", value: notificationsStatus)
                    Button {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    } label: {
                        Label("Open Settings", systemImage: "gear")
                    }
                    LabeledContent("App version", value: appVersion)
                    LabeledContent("Stored servers", value: "\(servers.count)")
                    LabeledContent("Stored addresses", value: "\(totalAddressCount)")
                    if activeServer != nil, let offlineMeta {
                        Toggle(
                            "Offline Shopping copy",
                            isOn: Binding(
                                get: { offlineMeta.enabled },
                                set: { onSetOfflineEnabled?($0) }
                            )
                        )
                        if offlineMeta.hasCopy {
                            LabeledContent("Offline copy size", value: formatOfflineBytes(offlineMeta.sizeBytes))
                            if let savedAt = offlineMeta.savedAt {
                                LabeledContent("Offline copy saved", value: formatOfflineSavedAt(savedAt))
                            }
                        } else {
                            LabeledContent("Offline copy", value: offlineMeta.enabled ? "Not saved yet" : "Off")
                        }
                        if offlineMeta.queueError {
                            LabeledContent("Waiting offline edits", value: "Could not read")
                        } else if offlineMeta.pendingCount > 0 {
                            LabeledContent("Waiting offline edits", value: "\(offlineMeta.pendingCount)")
                        }
                        if offlineMeta.hasCopy || offlineMeta.pendingCount > 0 || offlineMeta.queueError {
                            Button(role: .destructive) {
                                confirmRemoveOffline = true
                            } label: {
                                Text("Remove from this phone")
                            }
                        }
                    }
                } header: {
                    Text("Phone settings")
                }

                // 5. Reset (red, names active server)
                if activeServer != nil {
                    Section {
                        Button(role: .destructive) {
                            confirmReset = true
                        } label: {
                            Label("Reset the connection…", systemImage: "trash")
                                .foregroundStyle(.red)
                        }
                    } footer: {
                        Text("Forgets “\(serverName)” on this phone only. Other servers and your SpoolBook library are not affected.")
                    }
                }

                // 6. Try the demo (hidden when demo assets are not bundled)
                if let onTryDemo {
                    Section {
                        Button {
                            onDismiss()
                            onTryDemo()
                        } label: {
                            Label("Try the demo", systemImage: "play.circle")
                        }
                    } footer: {
                        Text("See SpoolBook with sample spools and a pretend printer. No server needed.")
                    }
                }

                // 7. Privacy policy (last row; both stores want it inside the app)
                if let url = URL(string: ConnectionModel.privacyPolicyURLString) {
                    Section {
                        Link(destination: url) {
                            Label("Privacy policy", systemImage: "hand.raised")
                        }
                    }
                }
            }
            .navigationTitle("Connection")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", action: onDismiss)
                }
            }
            .task {
                let settings = await UNUserNotificationCenter.current().notificationSettings()
                notificationsStatus = switch settings.authorizationStatus {
                case .authorized, .provisional, .ephemeral: "Allowed"
                case .denied: "Off"
                case .notDetermined: "Not asked"
                @unknown default: "Unknown"
                }
            }
            .alert("Rename server", isPresented: Binding(get: { renameTarget != nil }, set: { if !$0 { renameTarget = nil } })) {
                TextField("Server name", text: $renameDraft)
                Button("Save") {
                    if let target = renameTarget {
                        onRenameServer(target.id, renameDraft)
                    }
                    renameTarget = nil
                }
                Button("Cancel", role: .cancel) { renameTarget = nil }
            }
            .alert("Remove server?", isPresented: Binding(get: { removeTarget != nil }, set: { if !$0 { removeTarget = nil } })) {
                Button("Remove", role: .destructive) {
                    if let target = removeTarget {
                        onRemoveServer(target.id)
                    }
                    removeTarget = nil
                }
                Button("Cancel", role: .cancel) { removeTarget = nil }
            } message: {
                let name = ServerStore.displayName(for: removeTarget)
                let targetMeta = removeTarget.map { bridge.shoppingOfflineStore.meta(serverId: $0.id) }
                let extra: String = {
                    if targetMeta?.queueError == true {
                        return " Waiting offline edits for this server could not be read and will also be deleted."
                    }
                    let count = targetMeta?.pendingCount ?? 0
                    return count > 0 ? " \(count) waiting offline edit(s) that have not been saved to your computer yet will also be deleted." : ""
                }()
                Text("This phone will forget “\(name)”, its saved addresses, its certificate, and its pairing key.\(extra)")
            }
            .alert("Remove offline Shopping copy?", isPresented: $confirmRemoveOffline) {
                Button("Remove", role: .destructive) {
                    onRemoveOfflineData?()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                let extra: String = {
                    if offlineMeta?.queueError == true {
                        return " Waiting offline edits could not be read and will also be deleted."
                    }
                    let pending = offlineMeta?.pendingCount ?? 0
                    return pending > 0 ? " This will also delete \(pending) waiting offline edit(s) that have not been saved to your computer yet." : ""
                }()
                Text("Removes the saved offline Shopping list for \u{201C}\(serverName)\u{201D} from this phone and turns offline Shopping off.\(extra)")
            }
            .alert("Reset \(serverName)?", isPresented: $confirmReset) {
                Button("Reset connection", role: .destructive) {
                    onDismiss()
                    onResetConfirmed()
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                let extra: String = {
                    if offlineMeta?.queueError == true {
                        return " Waiting offline edits could not be read and will also be deleted."
                    }
                    let pending = offlineMeta?.pendingCount ?? 0
                    return pending > 0 ? " \(pending) waiting offline edit(s) that have not been saved to your computer yet will also be deleted." : ""
                }()
                Text("This phone will forget “\(serverName)”, its saved addresses, its certificate, and its pairing key.\(extra) Nothing in your SpoolBook library will change.")
            }
        }
    }

    private func buildTroubleshootSteps() -> [TroubleshootStep] {
        var failed = false
        func next(_ id: String, _ title: String, _ ok: Bool, _ detail: String, _ fix: String) -> TroubleshootStep {
            if failed {
                return TroubleshootStep(id: id, title: title, status: .skipped, detail: "Skipped until the earlier step passes.", fix: nil)
            }
            if !ok {
                failed = true
                return TroubleshootStep(id: id, title: title, status: .fail, detail: detail, fix: fix)
            }
            return TroubleshootStep(id: id, title: title, status: .pass, detail: detail, fix: nil)
        }

        let hasNetwork = !bridge.isOffline
        let localAllowed = !bridge.localNetwork.denied
        let anyDns = probeResults.contains { if case .dnsNotFound = $0.state { return true } else { return false } }
        let anyAnswered = pageLoaded || probeResults.contains { if case .answered = $0.state { return true } else { return false } }
        let anyCertMismatch = probeResults.contains { if case .certMismatch = $0.state { return true } else { return false } }
        let anyRemoved = probeResults.contains { if case .removed = $0.state { return true } else { return false } }

        return [
            next(
                "net",
                "Network on",
                hasNetwork,
                hasNetwork ? "Connected to a network." : "No active Wi-Fi, cellular, or VPN connection.",
                "Turn on Wi-Fi or cellular data and try again."
            ),
            next(
                "local",
                "Local Network allowed",
                localAllowed,
                localAllowed ? "Allowed in iOS Settings." : "Local Network access is turned off for SpoolBook.",
                "Tap Open Settings and turn on Local Network for SpoolBook."
            ),
            next(
                "dns",
                "Name found",
                !(anyDns && !anyAnswered),
                anyDns && !anyAnswered ? "Couldn't look up the Hub's address name." : "Address name resolved.",
                "Check that this phone is on the same Wi-Fi as your Hub (or connected via VPN/Tailscale)."
            ),
            next(
                "answer",
                "Address answers",
                anyAnswered || anyCertMismatch || anyRemoved,
                anyAnswered ? "Hub replied to check." : "None of the saved addresses answered.",
                "Make sure SpoolBook is running on your computer and sharing is turned on."
            ),
            next(
                "cert",
                "Certificate is the paired one",
                !anyCertMismatch,
                anyCertMismatch ? "A server answered with a different certificate." : "Certificate matches the paired Hub.",
                "If you reinstalled or moved your Hub, reset the connection and pair again."
            ),
            next(
                "paired",
                "Phone is still paired",
                !anyRemoved,
                anyRemoved ? "This phone was removed from the Hub's Devices list." : "Pairing is active.",
                "Open SpoolBook on your computer and pair this phone again."
            ),
            next(
                "page",
                "Page loads",
                pageLoaded || buttonState == .connected,
                pageLoaded || buttonState == .connected ? "Hub web page loaded." : "Page is not loaded yet.",
                "Tap Reconnect to reload the Hub page."
            ),
        ]
    }

    /// Plain-text report with zero pairing tokens.
    private func formatReport(steps: [TroubleshootStep]) -> String {
        var lines: [String] = []
        lines.append("SpoolBook iOS Diagnostics")
        lines.append("App: \(appVersion)")
        lines.append("Server: \(serverName)")
        lines.append("State: \(buttonState.label)")
        if let origin = activeOrigin, !origin.isEmpty {
            lines.append("Address in use: \(ConnectionModel.displayAddress(origin))")
        }
        lines.append("Last heard: \(lastHeardText)")
        lines.append("Servers stored: \(servers.count), Addresses stored: \(totalAddressCount)")
        lines.append("Permissions: Local Network=\(localNetworkStatus), Camera=\(cameraStatus), Notifications=\(notificationsStatus)")
        lines.append("")
        lines.append("Checks:")
        for step in steps {
            let tag = step.status == .pass ? "[PASS]" : (step.status == .fail ? "[FAIL]" : "[SKIP]")
            lines.append("\(tag) \(step.title) - \(step.detail)")
            if let fix = step.fix { lines.append("  Next: \(fix)") }
        }
        return lines.joined(separator: "\n")
    }
}
