import SwiftUI

struct ContentView: View {
    @EnvironmentObject var bridge: Bridge
    @Environment(\.scenePhase) private var phase
    @State private var hubOrigin: String = HubAddresses.hubOrigin
    /// The pairing link just scanned (it carries the one-time code); used once.
    @State private var pairLink: URL?
    /// Where the page opens, once one of the Hub's addresses has answered.
    @State private var start: URL?

    // Connection screen state
    @State private var isFinding = false
    @State private var showActions = false
    @State private var probeResults: [AddressProbeResult] = []
    @State private var failureReason: ConnectionReason?
    @State private var detailsText = ""
    @State private var probeGeneration = 0
    @State private var retryAttempt = 0
    @State private var nextRetryInSeconds: Int?
    @State private var skipNextProbe = false

    var body: some View {
        Group {
            if !hubOrigin.isEmpty, start == nil {
                ConnectionView(
                    isFinding: isFinding,
                    showActions: showActions,
                    results: probeResults,
                    reason: failureReason,
                    detailsText: detailsText,
                    nextRetryInSeconds: nextRetryInSeconds,
                    onRetry: { triggerRetry(resetBackoff: true) },
                    onResetConfirmed: { bridge.forget() }
                )
                .task(id: "\(hubOrigin)|\(probeGeneration)") {
                    await runProbeCycle()
                }
            } else if let start {
                GeometryReader { geo in
                    VStack(spacing: 0) {
                        if let mode = bridge.panel {
                            ScannerPanel(mode: mode)
                                .frame(height: geo.size.height * (mode == .label ? 0.5 : 0.42))
                                .transition(.move(edge: .top))
                        }
                        ReconnectingBar(visible: bridge.isOffline)
                        HubWebView(start: start) { failingUrl, state, detail in
                            let failingOrigin = URL(string: failingUrl).map { HubAddresses.origin(of: $0) } ?? hubOrigin
                            let res = [AddressProbeResult(address: failingOrigin, state: state, detail: detail)]
                            probeResults = res
                            failureReason = ConnectionModel.classify(
                                results: res,
                                isOffline: bridge.isOffline,
                                localNetworkDenied: bridge.localNetwork.denied
                            )
                            detailsText = detail
                            isFinding = false
                            showActions = true
                            nextRetryInSeconds = nil
                            skipNextProbe = true
                            self.start = nil
                        }
                    }
                    .animation(.easeOut(duration: 0.2), value: bridge.panel)
                    .animation(.easeOut(duration: 0.2), value: bridge.isOffline)
                }
            } else {
                PairView { link in
                    // "#<code>&alt=host1,host2": the Hub's other addresses, for when the first doesn't resolve.
                    let fragment = link.fragment ?? ""
                    let alt = fragment.components(separatedBy: "&").first { $0.hasPrefix("alt=") }.map { String($0.dropFirst(4)).components(separatedBy: ",") } ?? []
                    let origin = HubAddresses.origin(of: link)
                    ServerStore.beginNewServer(origin: origin, alt: alt)
                    pairLink = link
                    hubOrigin = origin
                    triggerRetry(resetBackoff: true)
                }
            }
        }
        .fullScreenCover(item: $bridge.oneShot) { req in
            OneShotScanner(request: req)
        }
        .sheet(item: $bridge.site) { req in
            SiteSheet(request: req).environmentObject(bridge)
        }
        .onAppear {
            ServerStore.migrateIfNeeded()
            if hubOrigin.isEmpty { hubOrigin = HubAddresses.hubOrigin }
            bridge.localNetwork.check()
            bridge.watchNetwork()
        }
        .onChange(of: phase) { _, now in
            // Back from the background: the old connections may be dead (new network, VPN).
            if now == .active {
                if start != nil {
                    bridge.emit("spoolbook-network", ["reason": "foreground"])
                } else if !hubOrigin.isEmpty {
                    triggerRetry(resetBackoff: true)
                }
            }
        }
        .onChange(of: bridge.networkChangeTick) { _, tick in
            if tick > 0, !hubOrigin.isEmpty, start == nil {
                triggerRetry(resetBackoff: true)
            }
        }
        .onReceive(bridge.reconnect) { _ in
            // A new web view at whichever address answers now.
            bridge.panel = nil
            start = nil
            triggerRetry(resetBackoff: true)
        }
        .onReceive(bridge.$origin.compactMap { $0 }) { o in
            if o != hubOrigin {
                hubOrigin = o
                HubAddresses.hubOrigin = o
            }
        }
        .onReceive(bridge.forgot) { _ in
            pairLink = nil
            start = nil
            hubOrigin = ""
            isFinding = false
            showActions = false
            probeResults = []
            failureReason = nil
            detailsText = ""
            retryAttempt = 0
            nextRetryInSeconds = nil
        }
    }

    private func triggerRetry(resetBackoff: Bool) {
        if resetBackoff { retryAttempt = 0 }
        skipNextProbe = false
        nextRetryInSeconds = nil
        probeGeneration += 1
    }

    /// Probes every address the Hub is known by side by side, updating the
    /// connection screen live. Never opens a blank web view when none answers.
    private func runProbeCycle() async {
        guard !hubOrigin.isEmpty, start == nil else { return }
        if skipNextProbe {
            skipNextProbe = false
            return
        }

        let candidates = [hubOrigin] + HubAddresses.all.filter { $0 != hubOrigin }
        isFinding = true
        showActions = false
        failureReason = nil
        nextRetryInSeconds = nil
        probeResults = candidates.map { AddressProbeResult(address: $0, state: .trying) }

        let revealTask = Task {
            try? await Task.sleep(nanoseconds: UInt64(ConnectionModel.actionsRevealDelaySeconds * 1_000_000_000))
            if !Task.isCancelled {
                await MainActor.run { showActions = true }
            }
        }

        let offlineNow = bridge.isOffline
        let localDenied = bridge.localNetwork.denied
        let isPairing = pairLink != nil

        let summary = await HubProbe.probeAll(
            candidates,
            token: TokenStore.read(),
            isPairing: isPairing,
            isOffline: offlineNow,
            localNetworkDenied: localDenied,
            timeout: 4
        ) { updated in
            if let idx = probeResults.firstIndex(where: { $0.address == updated.address }) {
                probeResults[idx] = updated
            }
        }
        revealTask.cancel()
        guard !Task.isCancelled else { return }

        if let winner = summary.winner {
            if let info = summary.winnerInfo {
                ServerStore.setActiveNameIfBlank(info.name)
                if !info.urls.isEmpty { HubAddresses.add(info.urls) }
            }
            let base = URL(string: winner) ?? URL(string: hubOrigin)!
            let resolved = pairLink.map { HubAddresses.rebase($0, onto: base) } ?? base
            pairLink = nil
            if winner != hubOrigin {
                hubOrigin = winner
                HubAddresses.hubOrigin = winner
            }
            isFinding = false
            retryAttempt = 0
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
                certDetail: HubTrust.lastDetail
            )
            isFinding = false
            showActions = true

            if ConnectionModel.copy(for: reason).allowAutoRetry {
                let waitSec = ConnectionModel.retryDelaySeconds(attempt: retryAttempt)
                retryAttempt += 1
                for remaining in stride(from: waitSec, through: 1, by: -1) {
                    nextRetryInSeconds = remaining
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    if Task.isCancelled { return }
                }
                nextRetryInSeconds = nil
                probeGeneration += 1
            }
        }
    }
}

/// First run: scan the pairing QR the computer shows.
struct PairView: View {
    @EnvironmentObject var bridge: Bridge
    var onLink: (URL) -> Void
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
                        guard let link = result?.codes.compactMap({ Self.pairURL($0.text) }).first else {
                            if result != nil { error = "That isn't a SpoolBook pairing code." }
                            return
                        }
                        onLink(link)
                    }
                } label: {
                    Label("Scan the pairing code", systemImage: "qrcode.viewfinder")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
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
                            if let link = Self.pairURL(typed) { onLink(link) } else { error = "That isn't a SpoolBook pairing link." }
                        }
                    }
                }
            }
            .padding(24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
    }

    static func pairURL(_ text: String) -> URL? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https", url.host != nil, url.path == "/pair", url.fragment?.isEmpty == false else { return nil }
        return url
    }
}
