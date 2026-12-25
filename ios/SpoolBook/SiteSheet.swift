import SwiftUI
import UIKit
import WebKit

/// A model site the page asked to open (`spoolbookNative.openSite`).
struct SiteRequest: Identifiable {
    let id = UUID()
    let url: URL
    /// The site's name ("MakerWorld"), for the bar and the model's notes.
    let name: String
}

/// File types the Vault can bring in. Anything else is offered to share instead.
private let modelTypes = ModelSitePolicy.modelTypes

/// Model sites in a sheet that slides up over the app, like other apps' in-app
/// browsers. Sign-ins stay in the app. A model downloaded here goes straight to
/// the Hub, which puts it in the Vault for Incoming review with the page it came
/// from kept as its source.
struct SiteSheet: View {
    let request: SiteRequest
    @EnvironmentObject var bridge: Bridge
    @StateObject private var site = SiteModel()

    var body: some View {
        VStack(spacing: 0) {
            bar
            if site.loading {
                ProgressView(value: site.progress).progressViewStyle(.linear).frame(height: 2)
            } else {
                Divider()
            }
            SiteWebView(site: site, start: request.url)
            if let note = site.note { banner(note) }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(site.sending)
        .onAppear {
            site.bridge = bridge
            site.siteName = request.name
        }
        .onDisappear { site.cleanUp() }
    }

    private var bar: some View {
        HStack(spacing: 4) {
            Button { bridge.site = nil } label: {
                Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 40, height: 40)
            }
            .accessibilityLabel("Close")
            Button { site.web?.goBack() } label: {
                Image(systemName: "chevron.backward").frame(width: 36, height: 40)
            }
            .disabled(!site.canGoBack)
            .accessibilityLabel("Back")
            VStack(spacing: 1) {
                Text(site.title.isEmpty ? request.name : site.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                let host = site.url?.host ?? request.url.host ?? ""
                let serverLabel = ServerStore.servers().count >= 2 ? " \u{00B7} \(ServerStore.displayName(for: ServerStore.activeServer()))" : ""
                Text(host + serverLabel).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            Button { UIApplication.shared.open(site.url ?? request.url) } label: {
                Image(systemName: "safari").frame(width: 40, height: 40)
            }
            .accessibilityLabel("Open in browser")
            ShareLink(item: site.url ?? request.url) {
                Image(systemName: "square.and.arrow.up").frame(width: 40, height: 40)
            }
            .accessibilityLabel("Share")
        }
        .padding(.horizontal, 8)
        .padding(.top, 10)
        .padding(.bottom, 4)
    }

    @ViewBuilder
    private func banner(_ note: SiteModel.Note) -> some View {
        HStack(spacing: 10) {
            switch note {
            case .sending(let name):
                ProgressView()
                Text("Sending \(name) to your Vault…").font(.callout).lineLimit(2)
                Spacer()
            case .sent(let name, let id, let duplicate):
                Image(systemName: duplicate ? "checkmark.circle" : "checkmark.circle.fill").foregroundStyle(.green)
                Text(duplicate ? "\(name) is already in your Vault." : "\(name) is in your Vault, waiting in Incoming review.").font(.callout).lineLimit(3)
                Spacer()
                Button("Show") {
                    bridge.site = nil
                    bridge.emit("spoolbook-go", ["page": "vault", "focus": id])
                }
                .buttonStyle(.borderedProminent)
            case .failed(let message, let file):
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                Text(message).font(.callout).lineLimit(4)
                Spacer()
                if let file {
                    ShareLink(item: file) { Text("Share file") }.buttonStyle(.bordered)
                }
            case .blocked(let target):
                Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
                Text(ModelSitePolicy.blockedMessage).font(.callout).lineLimit(3)
                Spacer()
                Button("Open in browser") {
                    UIApplication.shared.open(target)
                    site.note = nil
                }
                .buttonStyle(.borderedProminent)
            }
            if !site.sending {
                Button { site.note = nil } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                    .accessibilityLabel("Dismiss")
            }
        }
        .padding(12)
        .background(.regularMaterial)
    }
}

/// The site's web view: its own pages and sign-ins, downloads caught.
struct SiteWebView: UIViewRepresentable {
    let site: SiteModel
    let start: URL

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        let web = PageWebView(frame: .zero, configuration: config)
        web.navigationDelegate = site
        web.uiDelegate = site
        web.allowsBackForwardNavigationGestures = true
        #if DEBUG
        web.isInspectable = true
        #endif
        site.attach(web)
        if ModelSitePolicy.isAllowed(start) {
            web.load(URLRequest(url: start))
        } else {
            site.note = .blocked(start)
        }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
}

@MainActor
final class SiteModel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    enum Note {
        case sending(String)
        case sent(String, id: String, duplicate: Bool)
        case failed(String, file: URL?)
        case blocked(URL)
    }

    @Published var title = ""
    @Published var url: URL?
    @Published var canGoBack = false
    @Published var loading = false
    @Published var progress = 0.0
    @Published var note: Note?
    @Published var sending = false
    weak var web: WKWebView?
    weak var bridge: Bridge?
    var siteName = ""

    /// Each download: where it goes, and the page it started from.
    private var downloads: [ObjectIdentifier: (file: URL, page: URL?, title: String)] = [:]
    private var watches: [NSKeyValueObservation] = []
    /// Downloads wait here until they're sent; emptied when the sheet closes.
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent("site-downloads-\(UUID().uuidString)")

    func attach(_ web: WKWebView) {
        self.web = web
        watches = [
            web.observe(\.title) { [weak self] w, _ in Task { @MainActor in self?.title = w.title ?? "" } },
            web.observe(\.url) { [weak self] w, _ in Task { @MainActor in self?.url = w.url } },
            web.observe(\.canGoBack) { [weak self] w, _ in Task { @MainActor in self?.canGoBack = w.canGoBack } },
            web.observe(\.isLoading) { [weak self] w, _ in Task { @MainActor in self?.loading = w.isLoading } },
            web.observe(\.estimatedProgress) { [weak self] w, _ in Task { @MainActor in self?.progress = w.estimatedProgress } },
        ]
    }

    func cleanUp() {
        watches = []
        try? FileManager.default.removeItem(at: folder)
    }

    // ---- what becomes a download ----
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let u = action.request.url
        if action.shouldPerformDownload {
            let page = webView.url ?? action.sourceFrame.request.url
            if ModelSitePolicy.isDownloadAllowed(downloadURL: u, fromPage: page) {
                return decisionHandler(.download)
            }
            if let u { note = .blocked(u) }
            return decisionHandler(.cancel)
        }
        guard let u, let scheme = u.scheme?.lowercased() else {
            return decisionHandler(.allow)
        }
        // Only web pages here; mail, app links and the like go to iOS.
        if !["http", "https", "about", "blob", "data"].contains(scheme) {
            UIApplication.shared.open(u)
            return decisionHandler(.cancel)
        }
        // Subframes / iframes may load as normal so captchas and sign-in keep working.
        if let target = action.targetFrame, !target.isMainFrame {
            return decisionHandler(.allow)
        }
        // Main-frame about/blob/data are allowed when already inside a sheet.
        if ["about", "blob", "data"].contains(scheme) {
            return decisionHandler(.allow)
        }
        if ModelSitePolicy.isAllowed(u) {
            return decisionHandler(.allow)
        }
        // The file itself, on the site's storage host.
        if ModelSitePolicy.isModelFileLink(u, fromPage: webView.url) {
            return decisionHandler(.download)
        }
        // Disallowed main-frame URL: tapped links open in browser; redirects stop with a note.
        if action.navigationType == .linkActivated {
            UIApplication.shared.open(u)
        } else {
            note = .blocked(u)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let http = response.response as? HTTPURLResponse
        let disposition = (http?.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased()
        let ext = (response.response.suggestedFilename as NSString?)?.pathExtension.lowercased() ?? ""
        if disposition.hasPrefix("attachment") || !response.canShowMIMEType || (response.isForMainFrame && modelTypes.contains(ext)) {
            let targetURL = response.response.url
            if ModelSitePolicy.isDownloadAllowed(downloadURL: targetURL, fromPage: webView.url) {
                return decisionHandler(.download)
            }
            if let targetURL { note = .blocked(targetURL) }
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { started(download) }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { started(download) }

    /// New windows apply the same allow-list as main-frame navigation.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard action.targetFrame == nil, let u = action.request.url else { return nil }
        if ModelSitePolicy.isAllowed(u) || ModelSitePolicy.isModelFileLink(u, fromPage: webView.url) {
            webView.load(action.request)
        } else if action.navigationType == .linkActivated {
            UIApplication.shared.open(u)
        } else {
            note = .blocked(u)
        }
        return nil
    }

    private func started(_ download: WKDownload) {
        download.delegate = self
        downloads[ObjectIdentifier(download)] = (folder, web?.url, web?.title ?? "")
    }

    // ---- the download itself ----
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = folder.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = suggestedFilename.isEmpty ? "download" : suggestedFilename
        let file = dir.appendingPathComponent(name)
        downloads[ObjectIdentifier(download)]?.file = file
        note = .sending(name)
        sending = true
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let d = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        Task { await send(d.file, page: d.page, title: d.title) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let d = downloads.removeValue(forKey: ObjectIdentifier(download))
        sending = false
        note = .failed("The download of \(d?.file.lastPathComponent ?? "the file") didn't finish. Try it again on the site.", file: nil)
    }

    // ---- to the Hub ----
    private func send(_ file: URL, page: URL?, title: String) async {
        let name = file.lastPathComponent
        defer { sending = false }
        guard modelTypes.contains(file.pathExtension.lowercased()) else {
            note = .failed("\(name) isn't a model file the Vault takes (3MF, STL, OBJ, STEP or ZIP).", file: file)
            return
        }
        let targetServerId = ServerStore.activeServerId
        guard let targetServerId,
              let server = ServerStore.server(id: targetServerId),
              let pinned = server.pinnedCA, !pinned.isEmpty,
              let token = TokenStore.read(serverId: targetServerId), !token.isEmpty else {
            note = .failed("This phone isn't connected to your SpoolBook Hub, so \(name) couldn't be sent.", file: file)
            return
        }
        let bridgeOrigin = bridge?.origin
        let matchesServer = bridgeOrigin.map { o in
            let lower = o.lowercased()
            return server.addresses.contains { $0.lowercased() == lower }
        } ?? false
        guard let origin = (matchesServer ? bridgeOrigin : nil) ?? server.addresses.first,
              let target = URL(string: origin + "/api/upload") else {
            note = .failed("This phone isn't connected to your SpoolBook Hub, so \(name) couldn't be sent.", file: file)
            return
        }
        note = .sending(name)
        var req = URLRequest(url: target, timeoutInterval: 900)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let enc = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "" }
        req.setValue(enc(name), forHTTPHeaderField: "X-SpoolBook-Name")
        if let page { req.setValue(enc(page.absoluteString), forHTTPHeaderField: "X-SpoolBook-Page") }
        if !title.isEmpty { req.setValue(enc(title), forHTTPHeaderField: "X-SpoolBook-Title") }
        if !siteName.isEmpty { req.setValue(enc(siteName), forHTTPHeaderField: "X-SpoolBook-Site") }
        let session = URLSession(configuration: .default, delegate: HubSessionTrust(serverId: targetServerId, pinnedOverride: pinned), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (data, response) = try await session.upload(for: req, fromFile: file)
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                note = .failed("\(name) couldn't go to your Vault: \(json["error"] as? String ?? "the Hub said no").", file: file)
                return
            }
            let shown = (json["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? name
            note = .sent(shown, id: json["id"] as? String ?? "", duplicate: json["duplicate"] as? Bool ?? false)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        } catch {
            note = .failed("\(name) couldn't reach your Hub: \(error.localizedDescription)", file: file)
        }
    }
}

/// Uploads to the Hub trust its own certificate authority, like the Hub's page does.
final class HubSessionTrust: NSObject, URLSessionDelegate {
    let serverId: String?
    let pinnedOverride: String?

    init(serverId: String? = nil, pinnedOverride: String? = nil) {
        self.serverId = serverId
        self.pinnedOverride = pinnedOverride
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = challenge.protectionSpace.serverTrust else {
            return completionHandler(.performDefaultHandling, nil)
        }
        switch HubTrust.check(trust, host: challenge.protectionSpace.host, requirePinnedCA: (pinnedOverride?.isEmpty == false), serverId: serverId, pinnedOverride: pinnedOverride).verdict {
        case .trusted: completionHandler(.useCredential, URLCredential(trust: trust))
        case .system: completionHandler(.performDefaultHandling, nil)
        case .refused: completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
}
