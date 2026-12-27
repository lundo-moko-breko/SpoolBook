import SwiftUI

struct ContentView: View {
    @EnvironmentObject var bridge: Bridge
    @Environment(\.scenePhase) private var phase
    @State private var activeServerId: String = ServerStore.activeServerId ?? ""
    @State private var servers: [ServerRecord] = ServerStore.servers()
    @State private var hubOrigin: String = HubAddresses.hubOrigin
    /// The address currently in use by the open WebView (kept separate from the user's saved order).
    @State private var activeOrigin: String?
    /// The pairing link just scanned (it carries the one-time code); used once.
    @State private var pairLink: URL?
    /// Where the page opens, once one of the Hub's addresses has answered.
    @State private var start: URL?
    @State private var showAddresses = false
    @State private var showConnectionPanel = false
    @State private var showAddServer = false
    @State private var showDemo = false
    @State private var showShoppingOffline = false
    @State private var offlineMetaTick = 0
    @State private var pageLoaded = false

    // Connection screen state
    @State private var isFinding = false
    @State private var showActions = false
    @State private var hasCompletedInitialSearch = false
    @State private var probeResults: [AddressProbeResult] = []
    @State private var failureReason: ConnectionReason?
    @State private var detailsText = ""
    @State private var probeGeneration = 0
    @State private var retryAttempt = 0
    @State private var nextRetryInSeconds: Int?
    @State private var initialDelaySeconds = 0

    // Foreground reachability check state for the ReconnectingBar
    @State private var reconnectingMisses = 0
    @State private var pingTriggerTick = 0

    @State private var probeGuard = ProbeUpdateGuard()

    /// The page (server and address) that has given the connection button a place, and the one that hasn't.
    @State private var roomSeen: String?
    @State private var ownRow: String?

    private var connectionButtonState: ConnectionButtonState {
        if bridge.isOffline { return .offline }
        if start != nil {
            return reconnectingMisses >= ConnectionModel.reconnectingMissThreshold ? .offline : .connected
        }
        if isFinding { return .checking }
        return .offline
    }

    @State private var demoEdge: EdgeColor?
    @State private var shoppingEdge: EdgeColor?
    private var scannerOpen: Bool { bridge.panel != nil || bridge.oneShot != nil }

    /// The page on top, if one is showing. Connection screens follow the phone's own colors.
    private var topEdge: EdgeColor? {
        if showShoppingOffline, !activeServerId.isEmpty { return shoppingEdge }
        if showDemo { return demoEdge }
        return start != nil && !hubOrigin.isEmpty ? bridge.pageEdge : nil
    }

    /// Whether what's under the clock is dark. Nil leaves the clock to the system.
    private var darkUnderClock: Bool? {
        if scannerOpen { return true }
        return bridge.site == nil ? topEdge?.isDark : nil
    }

    private var edgeBackground: Color {
        scannerOpen ? .black : (topEdge?.color ?? Color(uiColor: .systemBackground))
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            edgeBackground.ignoresSafeArea()
        Group {
            if !hubOrigin.isEmpty, start == nil {
                let activeRec = ServerStore.server(id: activeServerId) ?? ServerStore.activeServer()
                ConnectionView(
                    serverName: ServerStore.displayName(for: activeRec),
                    serverCount: servers.count,
                    isFinding: isFinding,
                    showActions: showActions,
                    results: probeResults,
                    reason: failureReason,
                    detailsText: detailsText,
                    nextRetryInSeconds: nextRetryInSeconds,
                    onRetry: { triggerRetry(resetBackoff: true) },
                    onOpenAddresses: { showAddresses = true },
                    onSwitchServer: servers.count >= 2 ? { showConnectionPanel = true } : nil,
                    onOpenShoppingMode: (ShoppingOfflineAssets.isAvailable() && !activeServerId.isEmpty && bridge.shoppingOfflineStore.meta(serverId: activeServerId).hasCopy) ? { showShoppingOffline = true } : nil,
                    onTryDemo: DemoAssets.isAvailable() ? { showDemo = true } : nil,
                    onResetConfirmed: {
                        // Cancel any running probe first so a late TLS callback
                        // cannot write into cleared state.
                        let idToForget = activeServerId.isEmpty ? ServerStore.activeServerId : activeServerId
                        probeGuard.cancelActive()
                        start = nil
                        activeOrigin = nil
                        bridge.origin = nil
                        bridge.lastHeardAt = nil
                        bridge.buttonRoom = nil
                        pairLink = nil
                        showAddresses = false
                        resetConnectionUi()
                        if let idToForget {
                            bridge.forgetServer(id: idToForget)
                        } else {
                            bridge.forget()
                        }
                        syncServersFromStore()
                    }
                )
                .task(id: "\(activeServerId)|\(hubOrigin)|\(probeGeneration)|\(showDemo)") {
                    await runProbeCycle()
                }
            } else if let start {
                let capturedRec = ServerStore.server(id: activeServerId) ?? ServerStore.activeServer()
                let capturedId = capturedRec?.id ?? activeServerId
                let capturedPin = capturedRec?.pinnedCA
                let capturedToken = capturedId.isEmpty ? TokenStore.read() : TokenStore.read(serverId: capturedId)
                let capturedAddrs = capturedRec?.addresses ?? HubAddresses.all
                GeometryReader { geo in
                    VStack(spacing: 0) {
                        if let mode = bridge.panel {
                            ScannerPanel(mode: mode)
                                .environment(\.colorScheme, .dark)
                                .frame(height: geo.size.height * (mode == .label ? 0.58 : 0.42))
                                .transition(.move(edge: .top))
                        }
                        ReconnectingBar(
                            visible: !showDemo && (bridge.isOffline || reconnectingMisses >= ConnectionModel.reconnectingMissThreshold)
                        )
                        // The pairing page and pages from an older Hub leave no room for the connection
                        // button. With several servers saved, give it a row of its own, so there's
                        // always a way to another server.
                        if !showDemo, ownRow == "\(capturedId)|\(start.absoluteString)", servers.count >= 2 {
                            ConnectionButton(state: connectionButtonState) {
                                servers = ServerStore.servers()
                                showConnectionPanel = true
                            }
                            .frame(maxWidth: .infinity, alignment: .trailing)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 4)
                        }
                        ZStack(alignment: .topTrailing) {
                            HubWebView(
                                serverId: capturedId,
                                pinnedCA: capturedPin,
                                token: capturedToken,
                                allowedAddresses: capturedAddrs,
                                start: start,
                                onPageFinished: {
                                    guard activeServerId == capturedId else { return }
                                    pageLoaded = true
                                    retryAttempt = 0
                                    reconnectingMisses = 0
                                    hasCompletedInitialSearch = false
                                },
                                onLoadFailed: { failingUrl, state, detail in
                                    guard activeServerId == capturedId else { return }
                                    let failingOrigin = URL(string: failingUrl).map { HubAddresses.origin(of: $0) } ?? (activeOrigin ?? hubOrigin)
                                    let res = [AddressProbeResult(address: failingOrigin, state: state, detail: detail)]
                                    let reason = ConnectionModel.classify(
                                        results: res,
                                        isOffline: bridge.isOffline,
                                        localNetworkDenied: bridge.localNetwork.denied
                                    )
                                    probeResults = res
                                    failureReason = reason
                                    detailsText = detail
                                    isFinding = false
                                    hasCompletedInitialSearch = true
                                    showActions = true
                                    reconnectingMisses = 0
                                    let waitSec = ConnectionModel.retryDelaySeconds(attempt: retryAttempt, reason: reason)
                                    retryAttempt += 1
                                    self.pageLoaded = false
                                    self.start = nil
                                    self.activeOrigin = nil
                                    self.bridge.origin = nil
                                    self.bridge.buttonRoom = nil
                                    triggerRetry(resetBackoff: false, delaySeconds: waitSec)
                                }
                            )
                            .id("\(capturedId)|\(start.absoluteString)")
                            if !showDemo, let room = bridge.buttonRoom {
                                ConnectionButton(state: connectionButtonState, compact: true) {
                                    servers = ServerStore.servers()
                                    showConnectionPanel = true
                                }
                                .padding(.trailing, max(0, room.right))
                                .padding(.top, max(0, room.top - max(0, (44 - room.height) / 2)))
                            }
                        }
                    }
                    .task(id: "\(capturedId)|\(start.absoluteString)|\(pageLoaded)|\(bridge.buttonRoom != nil)") {
                        let page = "\(capturedId)|\(start.absoluteString)"
                        if bridge.buttonRoom != nil {
                            roomSeen = page
                            ownRow = nil
                        } else if pageLoaded, roomSeen != page {
                            try? await Task.sleep(nanoseconds: 3_000_000_000)
                            if !Task.isCancelled { ownRow = page }
                        }
                    }
                    .animation(.easeOut(duration: 0.2), value: bridge.panel)
                    .animation(.easeOut(duration: 0.2), value: !showDemo && (bridge.isOffline || reconnectingMisses >= ConnectionModel.reconnectingMissThreshold))
                }
                .task(id: "\(capturedId)|\(start.absoluteString)|\(phase == .active)|\(pingTriggerTick)|\(showDemo)") {
                    await runForegroundPingLoop(serverId: capturedId, pinnedCA: capturedPin, activeURL: start)
                }
            } else {
                PairView(onTryDemo: DemoAssets.isAvailable() ? { showDemo = true } : nil) { parsed in
                    let origin = HubAddresses.origin(of: parsed.url)
                    let rec = ServerStore.beginNewServer(origin: origin, alt: parsed.alt)
                    HubTrust.beginPairing(expectedCAPrefix: parsed.caPrefix, serverId: rec.id)
                    pairLink = parsed.url
                    activeServerId = rec.id
                    servers = ServerStore.servers()
                    hubOrigin = origin
                    activeOrigin = nil
                    bridge.origin = nil
                    bridge.lastHeardAt = nil
                    bridge.buttonRoom = nil
                    start = nil
                    pageLoaded = false
                    resetConnectionUi()
                    triggerRetry(resetBackoff: true)
                }
            }
        }
        if !showDemo && !hubOrigin.isEmpty && start == nil {
            ConnectionButton(state: connectionButtonState) {
                servers = ServerStore.servers()
                showConnectionPanel = true
            }
            .padding(.top, 8)
            .padding(.trailing, 12)
        }
        if showShoppingOffline, !activeServerId.isEmpty {
            let hubBackNow = start != nil && !bridge.isOffline &&
                reconnectingMisses < ConnectionModel.reconnectingMissThreshold
            ShoppingOfflineWebView(
                serverId: activeServerId,
                store: bridge.shoppingOfflineStore,
                hubBack: hubBackNow,
                onEdgeColor: { shoppingEdge = $0 },
                onScanOnce: { done in
                    bridge.scanOnce(.label) { reading in
                        if let reading,
                           let data = try? JSONSerialization.data(withJSONObject: reading.json),
                           let str = String(data: data, encoding: .utf8) {
                            done(str)
                        } else {
                            done(nil)
                        }
                    }
                },
                onLeave: {
                    showShoppingOffline = false
                    offlineMetaTick += 1
                    bridge.emit("spoolbook-offline-left", nil)
                },
                onOpenLiveShopping: {
                    showShoppingOffline = false
                    offlineMetaTick += 1
                    if start != nil {
                        bridge.emit("spoolbook-offline-left", nil)
                        bridge.emit("spoolbook-go", ["page": "shopping"])
                    } else {
                        triggerRetry(resetBackoff: true)
                    }
                }
            )
            // Cover the connection screen below, also behind the home indicator.
            .background(edgeBackground.ignoresSafeArea())
            .zIndex(101)
        }
        if showDemo {
            DemoWebView(onLeave: { showDemo = false }, onEdgeColor: { demoEdge = $0 })
                .background(edgeBackground.ignoresSafeArea())
                .zIndex(100)
        }
        }
        .onChange(of: darkUnderClock, initial: true) { _, dark in ClockStyle.shared.set(dark: dark) }
        .fullScreenCover(item: $bridge.oneShot) { req in
            OneShotScanner(request: req)
                .environment(\.colorScheme, .dark)
        }
        .sheet(item: $bridge.site) { req in
            SiteSheet(request: req).environmentObject(bridge)
        }
        .sheet(isPresented: $showAddresses) {
            AddressesView(
                activeOrigin: start != nil ? activeOrigin : nil,
                onAddressesChanged: {
                    let first = HubAddresses.hubOrigin
                    if !first.isEmpty { hubOrigin = first }
                    if start == nil { triggerRetry(resetBackoff: true) }
                },
                onDismiss: { showAddresses = false }
            )
            .environmentObject(bridge)
        }
        .sheet(isPresented: $showConnectionPanel) {
            let activeRec = ServerStore.server(id: activeServerId) ?? ServerStore.activeServer()
            ConnectionPanelView(
                activeServer: activeRec,
                servers: servers,
                buttonState: connectionButtonState,
                activeOrigin: start != nil ? activeOrigin : nil,
                lastHeardAt: bridge.lastHeardAt,
                pageLoaded: pageLoaded,
                probeResults: probeResults,
                onCheckNow: {
                    if start != nil {
                        pingTriggerTick += 1
                    } else {
                        triggerRetry(resetBackoff: true)
                    }
                },
                onReconnect: {
                    bridge.panel = nil
                    bridge.origin = nil
                    bridge.lastHeardAt = nil
                    bridge.buttonRoom = nil
                    reconnectingMisses = 0
                    pageLoaded = false
                    start = nil
                    activeOrigin = nil
                    resetConnectionUi()
                    triggerRetry(resetBackoff: true)
                },
                onSwitchServer: { id in switchToServer(id: id) },
                onAddServer: { showAddServer = true },
                onRenameServer: { id, newName in
                    ServerStore.renameServer(id: id, name: newName)
                    servers = ServerStore.servers()
                },
                onRemoveServer: { id in
                    probeGuard.cancelActive()
                    bridge.forgetServer(id: id)
                    pageLoaded = false
                    start = nil
                    activeOrigin = nil
                    bridge.origin = nil
                    bridge.lastHeardAt = nil
                    bridge.buttonRoom = nil
                    syncServersFromStore()
                    if !hubOrigin.isEmpty { triggerRetry(resetBackoff: true) }
                },
                onOpenAddresses: { showAddresses = true },
                onResetConfirmed: {
                    let idToForget = activeServerId.isEmpty ? ServerStore.activeServerId : activeServerId
                    probeGuard.cancelActive()
                    pageLoaded = false
                    start = nil
                    activeOrigin = nil
                    bridge.origin = nil
                    bridge.lastHeardAt = nil
                    bridge.buttonRoom = nil
                    pairLink = nil
                    showAddresses = false
                    resetConnectionUi()
                    if let idToForget { bridge.forgetServer(id: idToForget) } else { bridge.forget() }
                    syncServersFromStore()
                },
                offlineMeta: {
                    _ = offlineMetaTick
                    return activeServerId.isEmpty ? nil : bridge.shoppingOfflineStore.meta(serverId: activeServerId)
                }(),
                onOpenShoppingMode: (ShoppingOfflineAssets.isAvailable() && !activeServerId.isEmpty && bridge.shoppingOfflineStore.meta(serverId: activeServerId).hasCopy) ? { showShoppingOffline = true } : nil,
                onSetOfflineEnabled: { enabled in
                    if !activeServerId.isEmpty {
                        bridge.shoppingOfflineStore.setEnabled(serverId: activeServerId, enabled: enabled)
                        offlineMetaTick += 1
                    }
                },
                onRemoveOfflineData: {
                    if !activeServerId.isEmpty {
                        bridge.shoppingOfflineStore.removeData(serverId: activeServerId)
                        offlineMetaTick += 1
                    }
                },
                onTryDemo: DemoAssets.isAvailable() ? { showDemo = true } : nil,
                onDismiss: { showConnectionPanel = false }
            )
            .environmentObject(bridge)
        }
        .sheet(isPresented: $showAddServer) {
            NavigationStack {
                PairView { parsed in
                    showAddServer = false
                    let origin = HubAddresses.origin(of: parsed.url)
                    let rec = ServerStore.beginNewServer(origin: origin, alt: parsed.alt)
                    HubTrust.beginPairing(expectedCAPrefix: parsed.caPrefix, serverId: rec.id)
                    pairLink = parsed.url
                    activeServerId = rec.id
                    servers = ServerStore.servers()
                    hubOrigin = origin
                    activeOrigin = nil
                    bridge.origin = nil
                    bridge.lastHeardAt = nil
                    bridge.buttonRoom = nil
                    pageLoaded = false
                    start = nil
                    resetConnectionUi()
                    triggerRetry(resetBackoff: true)
                }
                .environmentObject(bridge)
                .navigationTitle("Add a server")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { showAddServer = false }
                    }
                }
            }
        }
        .onAppear {
            ServerStore.migrateIfNeeded()
            syncServersFromStore()
            bridge.localNetwork.check()
            bridge.watchNetwork()
        }
        .onChange(of: phase) { _, now in
            // Back from the background: the old connections may be dead (new network, VPN).
            if now == .active, !showDemo {
                if start != nil {
                    bridge.emit("spoolbook-network", ["reason": "foreground"])
                    pingTriggerTick += 1
                } else if !hubOrigin.isEmpty && !isFinding {
                    triggerRetry(resetBackoff: true)
                }
            }
        }
        .onChange(of: bridge.networkChangeTick) { _, tick in
            if tick > 0, !showDemo {
                if !hubOrigin.isEmpty, start == nil {
                    triggerRetry(resetBackoff: true)
                } else if start != nil, phase == .active {
                    pingTriggerTick += 1
                }
            }
        }
        .onReceive(bridge.reconnect) { _ in
            // A new web view at whichever address answers now.
            bridge.panel = nil
            bridge.origin = nil
            bridge.lastHeardAt = nil
            bridge.buttonRoom = nil
            reconnectingMisses = 0
            start = nil
            activeOrigin = nil
            resetConnectionUi()
            triggerRetry(resetBackoff: true)
        }
        .onReceive(bridge.openAddresses) { _ in
            showAddresses = true
        }
        .onReceive(bridge.$origin.compactMap { $0 }) { o in
            activeOrigin = o
        }
        .onReceive(bridge.forgot) { _ in
            probeGuard.cancelActive()
            pairLink = nil
            start = nil
            activeOrigin = nil
            bridge.origin = nil
            bridge.lastHeardAt = nil
            bridge.buttonRoom = nil
            showAddresses = false
            resetConnectionUi()
            syncServersFromStore()
        }
    }

    private func syncServersFromStore() {
        let list = ServerStore.servers()
        servers = list
        if let active = ServerStore.activeServer() {
            activeServerId = active.id
            hubOrigin = active.addresses.first ?? ""
        } else {
            activeServerId = ""
            hubOrigin = ""
        }
    }

    private func switchToServer(id: String) {
        probeGuard.cancelActive()
        bridge.panel = nil
        bridge.site = nil
        bridge.origin = nil
        bridge.lastHeardAt = nil
        bridge.buttonRoom = nil
        guard let target = ServerStore.switchServer(id: id) else { return }
        servers = ServerStore.servers()
        activeServerId = target.id
        hubOrigin = target.addresses.first ?? ""
        activeOrigin = nil
        pairLink = nil
        start = nil
        showAddresses = false
        showConnectionPanel = false
        pageLoaded = false
        resetConnectionUi()
        triggerRetry(resetBackoff: true)
    }

    private func resetConnectionUi() {
        isFinding = false
        showActions = false
        hasCompletedInitialSearch = false
        probeResults = []
        failureReason = nil
        detailsText = ""
        retryAttempt = 0
        nextRetryInSeconds = nil
        initialDelaySeconds = 0
        reconnectingMisses = 0
    }

    private func triggerRetry(resetBackoff: Bool, delaySeconds: Int = 0) {
        if resetBackoff { retryAttempt = 0 }
        initialDelaySeconds = delaySeconds
        nextRetryInSeconds = nil
        probeGeneration += 1
    }

    /// Quiet foreground reachability check every 15s while a Hub page is open.
    /// Shows ReconnectingBar after 2 consecutive misses (or offline), hides on first answer,
    /// and pauses completely when backgrounded.
    private func runForegroundPingLoop(serverId: String, pinnedCA: String?, activeURL: URL) async {
        guard phase == .active, !showDemo else { return }

        var immediate = pingTriggerTick > 0
        let intervalNs = UInt64(ConnectionModel.foregroundPingIntervalSeconds * 1_000_000_000)
        while !Task.isCancelled {
            if !immediate {
                try? await Task.sleep(nanoseconds: intervalNs)
            }
            immediate = false
            guard !Task.isCancelled, activeServerId == serverId else { return }
            if bridge.isOffline {
                reconnectingMisses = ConnectionModel.reconnectingMissThreshold
            } else {
                // The page may have moved to another of the Hub's addresses since it opened.
                let target = (activeOrigin?.isEmpty == false ? activeOrigin! : HubAddresses.origin(of: activeURL))
                let ok = await HubProbe.ping(target, serverId: serverId, pinnedOverride: pinnedCA)
                guard !Task.isCancelled, activeServerId == serverId else { return }
                if ok { bridge.lastHeardAt = Date() }
                reconnectingMisses = ok ? 0 : (reconnectingMisses + 1)
            }
        }
    }

    /// Probes every address the Hub is known by (700 ms head start for the first, then
    /// the rest in parallel), updating the connection screen live. Never opens a blank web view.
    private func runProbeCycle() async {
        guard !showDemo, !hubOrigin.isEmpty, start == nil else { return }
        let capturedId = activeServerId.isEmpty ? (ServerStore.activeServerId ?? "") : activeServerId
        guard let capturedRec = ServerStore.server(id: capturedId) ?? ServerStore.activeServer() else { return }
        let myGen = probeGuard.beginNext()

        let waitBeforeProbe = initialDelaySeconds
        initialDelaySeconds = 0
        if waitBeforeProbe > 0 {
            isFinding = false
            for remaining in stride(from: waitBeforeProbe, through: 1, by: -1) {
                guard probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled) else { return }
                nextRetryInSeconds = remaining
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
            nextRetryInSeconds = nil
        }

        guard probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled) else { return }

        let saved = capturedRec.addresses
        let candidates = saved.isEmpty ? [hubOrigin] : saved
        isFinding = true
        nextRetryInSeconds = nil
        // Only the very first search hides actions for up to 4s. Later retries keep
        // the reason, message, buttons, and open details in place.
        if !hasCompletedInitialSearch {
            showActions = false
            failureReason = nil
        }
        probeResults = candidates.map { AddressProbeResult(address: $0, state: .trying) }

        let revealTask: Task<Void, Never>? = if !hasCompletedInitialSearch {
            Task {
                try? await Task.sleep(nanoseconds: UInt64(ConnectionModel.actionsRevealDelaySeconds * 1_000_000_000))
                await MainActor.run {
                    if probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled) {
                        showActions = true
                    }
                }
            }
        } else {
            nil
        }

        let offlineNow = bridge.isOffline
        let localDenied = bridge.localNetwork.denied
        let isPairing = pairLink != nil

        let capturedToken = TokenStore.read(serverId: capturedRec.id)
        let capturedPin = capturedRec.pinnedCA
        let summary = await HubProbe.probeAll(
            candidates,
            token: capturedToken,
            serverId: capturedRec.id,
            pinnedOverride: capturedPin,
            isPairing: isPairing,
            isOffline: offlineNow,
            localNetworkDenied: localDenied,
            timeout: 4,
            primaryHeadStart: ConnectionModel.primaryHeadStartSeconds
        ) { updated in
            guard probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled),
                  activeServerId == capturedRec.id else { return }
            if let idx = probeResults.firstIndex(where: { $0.address == updated.address }) {
                probeResults[idx] = updated
            }
        }
        revealTask?.cancel()
        // Pairing a Hub that's already saved folds the new entry into the saved one as soon as its
        // certificate is known. Go on under the saved one; this search then starts again there.
        if probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled), ServerStore.server(id: capturedRec.id) == nil {
            syncServersFromStore()
            return
        }
        guard probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled),
              activeServerId == capturedRec.id else { return }

        if let winner = summary.winner {
            bridge.lastHeardAt = Date()
            if let info = summary.winnerInfo {
                ServerStore.setNameIfBlank(serverId: capturedRec.id, name: info.name)
                if !info.urls.isEmpty { HubAddresses.addLearned(info.urls, serverId: capturedRec.id) }
                servers = ServerStore.servers()
            }
            let base = URL(string: winner) ?? URL(string: hubOrigin)!
            let resolved = pairLink.map { HubAddresses.rebase($0, onto: base) } ?? base
            pairLink = nil
            activeOrigin = winner
            isFinding = false
            // Do NOT reset retryAttempt here; only reset once the page finishes loading.
            start = resolved
        } else {
            let reason = ConnectionModel.classify(
                results: summary.results,
                isOffline: offlineNow,
                localNetworkDenied: localDenied
            )
            probeResults = summary.results
            failureReason = reason
            detailsText = ConnectionModel.formatDetails(
                results: summary.results,
                certDetail: nil
            )
            isFinding = false
            hasCompletedInitialSearch = true
            showActions = true

            if ConnectionModel.copy(for: reason).allowAutoRetry {
                let waitSec = ConnectionModel.retryDelaySeconds(attempt: retryAttempt, reason: reason)
                retryAttempt += 1
                for remaining in stride(from: waitSec, through: 1, by: -1) {
                    guard probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled) else { return }
                    nextRetryInSeconds = remaining
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                }
                nextRetryInSeconds = nil
                if probeGuard.shouldAccept(generation: myGen, isCancelled: Task.isCancelled) {
                    probeGeneration += 1
                }
            }
        }
    }
}

/// First run: scan the pairing QR the computer shows.
struct PairView: View {
    @EnvironmentObject var bridge: Bridge
    var onTryDemo: (() -> Void)? = nil
    var onLink: (HubAddresses.ParsedPairLink) -> Void
    @State private var typed = ""
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                Image("Emblem")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 96, height: 96)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                Text("SpoolBook").font(.largeTitle.bold())
                Text("On your computer, open SpoolBook, go to Settings, Devices, turn on sharing, and choose Pair a phone, tablet or Familiar. Then scan the code it shows.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                Button {
                    bridge.scanOnce(.qr) { result in
                        guard let parsed = result?.codes.compactMap({ HubAddresses.parsePairURL($0.text) }).first else {
                            if result != nil { error = "That isn't a SpoolBook pairing code." }
                            return
                        }
                        onLink(parsed)
                    }
                } label: {
                    Label("Scan the pairing code", systemImage: "qrcode.viewfinder")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                if let onTryDemo {
                    VStack(spacing: 4) {
                        Button(action: onTryDemo) {
                            Label("Try the demo", systemImage: "play.circle")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.large)
                        Text("See SpoolBook with sample spools and a pretend printer. No server needed.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Or paste the pairing link").font(.footnote).foregroundStyle(.secondary)
                    HStack {
                        TextField("https" + "://spoolbook.local/pair#…", text: $typed)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .textFieldStyle(.roundedBorder)
                        Button("Go") {
                            if let parsed = HubAddresses.parsePairURL(typed) { onLink(parsed) } else { error = "That isn't a SpoolBook pairing link." }
                        }
                    }
                }
                if let url = URL(string: ConnectionModel.privacyPolicyURLString) {
                    Link("Privacy policy", destination: url).font(.footnote)
                }
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
    }
}
