import SwiftUI

struct ContentView: View {
    @EnvironmentObject var bridge: Bridge
    @Environment(\.scenePhase) private var phase
    @AppStorage("hubOrigin") private var hubOrigin = ""
    /// The pairing link just scanned (it carries the one-time code); used once.
    @State private var pairLink: URL?
    /// Where the page opens, once the quickest of the Hub's addresses has answered.
    @State private var start: URL?

    var body: some View {
        Group {
            if !hubOrigin.isEmpty, start == nil {
                VStack(spacing: 12) {
                    ProgressView()
                    Text("Finding your SpoolBook…").foregroundStyle(.secondary)
                }
                .task(id: hubOrigin) { await pickAddress() }
            } else if let start {
                GeometryReader { geo in
                    VStack(spacing: 0) {
                        if let mode = bridge.panel {
                            ScannerPanel(mode: mode)
                                .frame(height: geo.size.height * (mode == .label ? 0.5 : 0.42))
                                .transition(.move(edge: .top))
                        }
                        HubWebView(start: start)
                    }
                    .animation(.easeOut(duration: 0.2), value: bridge.panel)
                }
            } else {
                PairView { link in
                    // "#<code>&alt=host1,host2": the Hub's other addresses, for when the first doesn't resolve.
                    let fragment = link.fragment ?? ""
                    let alt = fragment.components(separatedBy: "&").first { $0.hasPrefix("alt=") }.map { String($0.dropFirst(4)).components(separatedBy: ",") } ?? []
                    let origin = HubAddresses.origin(of: link)
                    HubAddresses.add([origin] + alt, first: true)
                    pairLink = link
                    hubOrigin = origin
                }
            }
        }
        .fullScreenCover(item: $bridge.oneShot) { req in
            OneShotScanner(request: req)
        }
        .sheet(item: $bridge.site) { req in
            SiteSheet(request: req).environmentObject(bridge)
        }
        .onAppear { bridge.localNetwork.check(); bridge.watchNetwork() }
        .onChange(of: phase) { _, now in
            // Back from the background: the old connections may be dead (new network, VPN).
            if now == .active { bridge.emit("spoolbook-network", ["reason": "foreground"]) }
        }
        .onReceive(bridge.reconnect) { _ in
            // A new web view at whichever address answers now.
            bridge.panel = nil
            start = nil
        }
        .onReceive(bridge.$origin.compactMap { $0 }) { o in
            if o != hubOrigin { hubOrigin = o }
        }
        .onReceive(bridge.forgot) { _ in
            pairLink = nil
            start = nil
            hubOrigin = ""
        }
    }

    /// Asks every address the Hub is known by at once and opens the first that
    /// answers. A home network IP always goes over Wi-Fi, so this works even
    /// when the phone looks names up over cellular (Wi-Fi Assist) or can't use
    /// .local names.
    private func pickAddress() async {
        let candidates = [hubOrigin] + HubAddresses.all.filter { $0 != hubOrigin }
        let winner = await HubProbe.fastest(candidates) ?? hubOrigin
        let base = URL(string: winner) ?? URL(string: hubOrigin)!
        start = pairLink.map { HubAddresses.rebase($0, onto: base) } ?? base
        pairLink = nil
        if winner != hubOrigin { hubOrigin = winner }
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
                        TextField("https://spoolbook.local/pair#…", text: $typed)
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
