import CryptoKit
import OSLog
import SwiftUI
import WebKit

let netLog = Logger(subsystem: "app.spoolbook.phone", category: "net")

/// Per-server WKWebsiteDataStore isolation (iOS 17+).
enum HubWebStorage {
    private static let pendingRemovalsKey = "pendingWebStoreRemovals_v1"

    static func identifier(for serverId: String) -> UUID {
        if let uuid = UUID(uuidString: serverId) { return uuid }
        let hash = Array(SHA256.hash(data: Data("spoolbook.server.\(serverId)".utf8)))
        var bytes = Array(hash.prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x40
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    static func store(for serverId: String) -> WKWebsiteDataStore {
        if #available(iOS 17.0, *) {
            return WKWebsiteDataStore(forIdentifier: identifier(for: serverId))
        }
        return .default()
    }

    /// Retries removing any website data stores whose deletion failed while a WebView was open.
    /// Call early at app start before any WebView is created.
    static func drainPendingRemovals() {
        guard #available(iOS 17.0, *) else { return }
        let defaults = UserDefaults.standard
        let pending = defaults.stringArray(forKey: pendingRemovalsKey) ?? []
        guard !pending.isEmpty else { return }
        for raw in pending {
            guard let uuid = UUID(uuidString: raw) else {
                removePending(raw)
                continue
            }
            WKWebsiteDataStore.remove(forIdentifier: uuid) { error in
                if error == nil {
                    removePending(raw)
                }
            }
        }
    }

    private static func addPending(_ uuidString: String) {
        let defaults = UserDefaults.standard
        var list = defaults.stringArray(forKey: pendingRemovalsKey) ?? []
        if !list.contains(uuidString) {
            list.append(uuidString)
            defaults.set(list, forKey: pendingRemovalsKey)
        }
    }

    private static func removePending(_ uuidString: String) {
        let defaults = UserDefaults.standard
        let list = (defaults.stringArray(forKey: pendingRemovalsKey) ?? []).filter { $0 != uuidString }
        if list.isEmpty {
            defaults.removeObject(forKey: pendingRemovalsKey)
        } else {
            defaults.set(list, forKey: pendingRemovalsKey)
        }
    }

    static func clear(serverId: String) {
        if #available(iOS 17.0, *) {
            let uuid = identifier(for: serverId)
            // Noted first, so it's still removed at the next start if the app is closed right now.
            addPending(uuid.uuidString)
            let targetStore = WKWebsiteDataStore(forIdentifier: uuid)
            let finishRemove = {
                WKWebsiteDataStore.remove(forIdentifier: uuid) { error in
                    if error == nil { removePending(uuid.uuidString) }
                }
            }
            // Empty cookies and web storage first, then attempt to delete the store itself.
            targetStore.removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                modifiedSince: .distantPast
            ) {
                finishRemove()
            }
        } else {
            WKWebsiteDataStore.default().removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                modifiedSince: .distantPast
            ) {}
        }
    }
}

/// The Hub's web app, with `window.spoolbookNative` added.
/// Bound strictly to one `serverId`, its isolated `WKWebsiteDataStore`, its pinned CA,
/// and its pairing token captured at creation so switching servers discards this WebView
/// completely and never leaks credentials across servers.
struct HubWebView: UIViewRepresentable {
    @EnvironmentObject var bridge: Bridge
    let serverId: String
    let pinnedCA: String?
    let token: String?
    let allowedAddresses: [String]
    let start: URL
    let onPageFinished: () -> Void
    let onLoadFailed: (_ failingUrl: String, _ state: AddressProbeState, _ detail: String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            bridge: bridge,
            serverId: serverId,
            pinnedCA: pinnedCA,
            allowedAddresses: allowedAddresses,
            onPageFinished: onPageFinished,
            onLoadFailed: onLoadFailed
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = HubWebStorage.store(for: serverId)
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let ucc = config.userContentController
        ucc.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "spoolbook")
        ucc.addUserScript(WKUserScript(source: Bridge.script(token: token), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        #if DEBUG
        web.isInspectable = true
        #endif
        web.scrollView.contentInsetAdjustmentBehavior = .automatic
        web.customUserAgent = nil
        bridge.web = web
        web.hideFormAccessoryBar()
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    /// Reads the color actually shown at the top of the page (elementFromPoint -> solid ancestor -> body).
    static let topColorJS = """
    (() => {
      const isSolid = (c) => {
        if (!c || c === 'transparent') return false;
        const m = c.match(/^rgba?\\(([^)]+)\\)$/);
        if (!m) return false;
        const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
        return parts.length < 4 || parts[3] >= 0.99;
      };
      let el = document.elementFromPoint(Math.floor(window.innerWidth / 2), 8);
      while (el) {
        const bg = getComputedStyle(el).backgroundColor;
        if (isSolid(bg)) return bg;
        el = el.parentElement;
      }
      if (document.body) {
        const bg = getComputedStyle(document.body).backgroundColor;
        if (isSolid(bg)) return bg;
      }
      return document.documentElement ? getComputedStyle(document.documentElement).backgroundColor : '';
    })()
    """

    static func parseRgb(_ raw: String?) -> (r: CGFloat, g: CGFloat, b: CGFloat)? {
        guard let raw else { return nil }
        let s = raw.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
        guard s.hasPrefix("rgb(") || s.hasPrefix("rgba("), s.hasSuffix(")") else { return nil }
        let inner = s.drop(while: { $0 != "(" }).dropFirst().dropLast()
        let parts = inner.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard parts.count >= 3, let r = parts[0], let g = parts[1], let b = parts[2] else { return nil }
        let a = parts.count >= 4 ? (parts[3] ?? 1.0) : 1.0
        guard a >= 0.99, r >= 0, r <= 255, g >= 0, g <= 255, b >= 0, b <= 255 else { return nil }
        return (CGFloat(r / 255.0), CGFloat(g / 255.0), CGFloat(b / 255.0))
    }

    static func isDark(r: CGFloat, g: CGFloat, b: CGFloat) -> Bool {
        // Relative luminance threshold matching Android's luminance() > 0.5 check.
        let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
        return lum <= 0.5
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        let bridge: Bridge
        let serverId: String
        let pinnedCA: String?
        let allowedAddresses: [String]
        let onPageFinished: () -> Void
        let onLoadFailed: (_ failingUrl: String, _ state: AddressProbeState, _ detail: String) -> Void
        /// Addresses tried for the current load, so falling back never loops.
        var tried = Set<String>()
        /// Per-host TLS refusal detail recorded for this WebView only (never shared static state).
        private let tlsLock = NSLock()
        private var refusedByHost: [String: String] = [:]

        init(
            bridge: Bridge,
            serverId: String,
            pinnedCA: String?,
            allowedAddresses: [String],
            onPageFinished: @escaping () -> Void,
            onLoadFailed: @escaping (_ failingUrl: String, _ state: AddressProbeState, _ detail: String) -> Void
        ) {
            self.bridge = bridge
            self.serverId = serverId
            self.pinnedCA = pinnedCA
            self.allowedAddresses = allowedAddresses
            self.onPageFinished = onPageFinished
            self.onLoadFailed = onLoadFailed
        }

        private func recordRefusal(host: String, detail: String) {
            tlsLock.lock()
            refusedByHost[host.lowercased()] = detail
            tlsLock.unlock()
        }

        private func takeRefusal(host: String?) -> String? {
            guard let host, !host.isEmpty else { return nil }
            tlsLock.lock()
            defer { tlsLock.unlock() }
            return refusedByHost.removeValue(forKey: host.lowercased())
        }

        private func clearRefusals() {
            tlsLock.lock()
            refusedByHost.removeAll()
            tlsLock.unlock()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let url = webView.url, url.scheme == "https" else { return }
            tried = []
            clearRefusals()
            let origin = HubAddresses.origin(of: url)
            MainActor.assumeIsolated {
                guard ServerStore.activeServerId == serverId else { return }
                bridge.origin = origin
                bridge.lastHeardAt = Date()
                bridge.flushPendingGo()
                onPageFinished()
            }
            // Learn the Hub's other addresses for next time (appended without reordering).
            webView.evaluateJavaScript("fetch('/api/hub').then(r => r.json()).then(j => j.urls && window.spoolbookNative.addresses(j.urls)).catch(() => {})")
            // Sample the top-of-page color immediately on load.
            webView.evaluateJavaScript(HubWebView.topColorJS) { [weak self] result, _ in
                guard let self, let rgb = HubWebView.parseRgb(result as? String) else { return }
                let color = Color(red: rgb.r, green: rgb.g, blue: rgb.b)
                let dark = HubWebView.isDark(r: rgb.r, g: rgb.g, b: rgb.b)
                DispatchQueue.main.async {
                    self.bridge.pageColor = color
                    self.bridge.pageColorIsDark = dark
                }
            }
        }

        // ---- calls from the page ----
        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            let body = message.body as? [String: Any] ?? [:]
            let origin = message.frameInfo.securityOrigin
            let portPart = origin.port > 0 ? ":\(origin.port)" : ""
            let sourceOrigin = "\(origin.protocol)://\(origin.host)\(portPart)"
            let isMainFrame = message.frameInfo.isMainFrame
            MainActor.assumeIsolated {
                bridge.handle(body, serverId: serverId, sourceOrigin: sourceOrigin, isMainFrame: isMainFrame, reply: replyHandler)
            }
        }

        // ---- the Hub's own certificate authority ----
        func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let trust = challenge.protectionSpace.serverTrust else {
                return completionHandler(.performDefaultHandling, nil)
            }
            let host = challenge.protectionSpace.host
            let hasPin = (pinnedCA?.isEmpty == false)
            let result = HubTrust.check(
                trust,
                host: host,
                requirePinnedCA: hasPin,
                serverId: serverId,
                pinnedOverride: pinnedCA
            )
            netLog.notice("TLS \(host, privacy: .public):\(challenge.protectionSpace.port) -> \(String(describing: result.verdict), privacy: .public) (\(result.detail, privacy: .public))")
            switch result.verdict {
            case .trusted:
                _ = takeRefusal(host: host)
                completionHandler(.useCredential, URLCredential(trust: trust))
            case .system where !hasPin:
                _ = takeRefusal(host: host)
                completionHandler(.performDefaultHandling, nil)
            case .system, .refused:
                recordRefusal(host: host, detail: result.detail)
                completionHandler(.cancelAuthenticationChallenge, nil)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed(webView, error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            failed(webView, error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            netLog.error("web content process ended; reloading")
            webView.reload()
        }

        /// Everything about a failed load, down to the TLS layer, in plain text.
        static func details(_ error: Error, _ web: WKWebView, certDetail: String?) -> String {
            var out: [String] = []
            var e: NSError? = error as NSError
            while let x = e {
                var line = "\(x.domain) \(x.code): \(x.localizedDescription)"
                if let url = (x.userInfo[NSURLErrorFailingURLStringErrorKey] as? String) ?? (x.userInfo[NSURLErrorFailingURLErrorKey] as? URL)?.absoluteString { line += " · \(url)" }
                if let d = x.userInfo["_kCFStreamErrorDomainKey"], let c = x.userInfo["_kCFStreamErrorCodeKey"] { line += " · stream \(d)/\(c)" }
                out.append(line)
                e = x.userInfo[NSUnderlyingErrorKey] as? NSError
            }
            if let certDetail, !certDetail.isEmpty { out.append("Certificate check: \(certDetail)") }
            if let u = web.url?.absoluteString { out.append("Page: \(u)") }
            out.append("Lockdown Mode for this app: \(web.configuration.defaultWebpagePreferences.isLockdownModeEnabled ? "on" : "off")")
            return out.joined(separator: "\n")
        }

        private func failed(_ webView: WKWebView, _ error: Error) {
            let e = error as NSError
            // Ignore WebKitErrorDomain 102 (frame load interrupted by download or external handler).
            if e.domain == "WebKitErrorDomain" && e.code == 102 {
                return
            }

            let failingURLObj = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL)
                ?? (e.userInfo[NSURLErrorFailingURLStringErrorKey] as? String).flatMap(URL.init(string:))
                ?? webView.url
            let failingUrl = failingURLObj?.absoluteString ?? ""
            let certDetail = takeRefusal(host: failingURLObj?.host)

            // Ignore ordinary cancelled loads unless our own TLS check refused this host.
            if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled && certDetail == nil {
                return
            }

            // The name didn't resolve or the address didn't answer: try this server's next address.
            let unreachable = [NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorTimedOut, NSURLErrorNetworkConnectionLost, NSURLErrorDNSLookupFailed]
            if certDetail == nil, e.domain == NSURLErrorDomain, unreachable.contains(e.code), let failing = failingURLObj {
                tried.insert(HubAddresses.origin(of: failing))
                let nextBase = allowedAddresses.first { base in
                    guard let b = URL(string: base), let host = b.host else { return false }
                    return !tried.contains(base) && (host != failing.host || b.port != failing.port)
                }
                if let nextBase, let b = URL(string: nextBase) {
                    let next = HubAddresses.rebase(failing, onto: b)
                    netLog.notice("\(failing.host ?? "", privacy: .public) unreachable (\(e.code)); trying \(next.host ?? "", privacy: .public)")
                    webView.load(URLRequest(url: next))
                    return
                }
            }

            let info = Self.details(error, webView, certDetail: certDetail)
            netLog.error("load failed: \(info, privacy: .public)")

            let state: AddressProbeState
            if let certDetail {
                state = .certMismatch(detail: certDetail)
            } else {
                switch e.code {
                case NSURLErrorNotConnectedToInternet, NSURLErrorDataNotAllowed:
                    state = .offline
                case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
                    state = .dnsNotFound
                case NSURLErrorTimedOut:
                    state = .timedOut
                case NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost:
                    state = .refused
                default:
                    state = .other(message: e.localizedDescription)
                }
            }

            MainActor.assumeIsolated {
                onLoadFailed(failingUrl, state, info)
            }
        }

        // ---- links to other sites open in Safari; the camera is allowed ----
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let url = action.request.url, action.navigationType == .linkActivated, url.host != webView.url?.host, url.scheme?.hasPrefix("http") == true {
                UIApplication.shared.open(url)
                return decisionHandler(.cancel)
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url { UIApplication.shared.open(url) }
            return nil
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host == webView.url?.host ? .grant : .prompt)
        }
    }
}

extension WKWebView {
    /// Hides iOS's own ^ v ✓ bar above the keyboard. Its arrows skip pull-downs;
    /// the page shows its own Prev / Next / Done bar instead.
    func hideFormAccessoryBar() {
        guard let content = scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }),
              let base: AnyClass = object_getClass(content) else { return }
        let name = "\(NSStringFromClass(base))_SpoolBookNoBar"
        var cls: AnyClass? = NSClassFromString(name)
        if cls == nil, let made = objc_allocateClassPair(base, name, 0) {
            let getter = #selector(getter: UIResponder.inputAccessoryView)
            let none: @convention(block) (AnyObject) -> UIView? = { _ in nil }
            if let m = class_getInstanceMethod(UIView.self, getter) {
                class_addMethod(made, getter, imp_implementationWithBlock(none), method_getTypeEncoding(m))
            }
            objc_registerClassPair(made)
            cls = made
        }
        if let cls { object_setClass(content, cls) }
    }
}
