import OSLog
import SwiftUI
import WebKit

let netLog = Logger(subsystem: "app.spoolbook.phone", category: "net")

/// The Hub's web app, with `window.spoolbookNative` added.
struct HubWebView: UIViewRepresentable {
    @EnvironmentObject var bridge: Bridge
    let start: URL

    func makeCoordinator() -> Coordinator { Coordinator(bridge: bridge) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let ucc = config.userContentController
        ucc.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "spoolbook")
        ucc.addUserScript(WKUserScript(source: Bridge.script(token: TokenStore.read()), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.isInspectable = true
        web.scrollView.contentInsetAdjustmentBehavior = .automatic
        web.customUserAgent = nil
        bridge.web = web
        web.hideFormAccessoryBar()
        web.load(URLRequest(url: start))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        let bridge: Bridge
        /// Addresses tried for the current load, so falling back never loops.
        var tried = Set<String>()
        init(bridge: Bridge) { self.bridge = bridge }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let url = webView.url, url.scheme == "https" else { return }
            tried = []
            let origin = HubAddresses.origin(of: url)
            MainActor.assumeIsolated {
                bridge.origin = origin
                bridge.flushPendingGo()
            }
            HubAddresses.add([origin], first: true)
            // Learn the Hub's other addresses for next time.
            webView.evaluateJavaScript("fetch('/api/hub').then(r => r.json()).then(j => j.urls && window.spoolbookNative.addresses(j.urls)).catch(() => {})")
        }

        // ---- calls from the page ----
        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            let body = message.body as? [String: Any] ?? [:]
            MainActor.assumeIsolated {
                bridge.handle(body, reply: replyHandler)
            }
        }

        // ---- the Hub's own certificate authority ----
        func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let trust = challenge.protectionSpace.serverTrust else {
                return completionHandler(.performDefaultHandling, nil)
            }
            let verdict = HubTrust.check(trust, host: challenge.protectionSpace.host)
            netLog.notice("TLS \(challenge.protectionSpace.host, privacy: .public):\(challenge.protectionSpace.port) -> \(String(describing: verdict), privacy: .public) (\(HubTrust.lastDetail ?? "", privacy: .public))")
            switch verdict {
            case .trusted: completionHandler(.useCredential, URLCredential(trust: trust))
            case .system: completionHandler(.performDefaultHandling, nil)
            case .refused: completionHandler(.cancelAuthenticationChallenge, nil)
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
        static func details(_ error: Error, _ web: WKWebView) -> String {
            var out: [String] = []
            var e: NSError? = error as NSError
            while let x = e {
                var line = "\(x.domain) \(x.code): \(x.localizedDescription)"
                if let url = (x.userInfo[NSURLErrorFailingURLStringErrorKey] as? String) ?? (x.userInfo[NSURLErrorFailingURLErrorKey] as? URL)?.absoluteString { line += " · \(url)" }
                if let d = x.userInfo["_kCFStreamErrorDomainKey"], let c = x.userInfo["_kCFStreamErrorCodeKey"] { line += " · stream \(d)/\(c)" }
                out.append(line)
                e = x.userInfo[NSUnderlyingErrorKey] as? NSError
            }
            if let d = HubTrust.lastDetail { out.append("Certificate check: \(d)") }
            if let u = web.url?.absoluteString { out.append("Page: \(u)") }
            out.append("Lockdown Mode for this app: \(web.configuration.defaultWebpagePreferences.isLockdownModeEnabled ? "on" : "off")")
            return out.joined(separator: "\n")
        }

        private func failed(_ webView: WKWebView, _ error: Error) {
            let e = error as NSError
            // The name didn't resolve or the address didn't answer: try the Hub's next address.
            let unreachable = [NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorTimedOut, NSURLErrorNetworkConnectionLost, NSURLErrorDNSLookupFailed]
            if e.domain == NSURLErrorDomain, unreachable.contains(e.code),
               let failing = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? (e.userInfo[NSURLErrorFailingURLStringErrorKey] as? String).flatMap(URL.init(string:)) {
                tried.insert(HubAddresses.origin(of: failing))
                if let next = HubAddresses.next(after: failing, tried: tried) {
                    netLog.notice("\(failing.host ?? "", privacy: .public) unreachable (\(e.code)); trying \(next.host ?? "", privacy: .public)")
                    webView.load(URLRequest(url: next))
                    return
                }
            }
            let info = Self.details(error, webView)
            netLog.error("load failed: \(info, privacy: .public)")
            if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled && HubTrust.lastRefused == nil { return }
            let esc = info.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            let detail = """
            <pre id="d" style="white-space:pre-wrap;color:#666;font-size:12px;background:#f4f4f4;padding:8px;border-radius:8px">\(esc)</pre>
            <p><a href="#" onclick="window.spoolbookNative && window.spoolbookNative.copy(document.getElementById('d').innerText); this.textContent='Copied'; return false">Copy details</a></p>
            """
            if HubTrust.lastRefused != nil { return show(webView, HubTrust.refusedPage + detail) }
            let retry = (e.userInfo[NSURLErrorFailingURLStringErrorKey] as? String) ?? (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL)?.absoluteString ?? webView.url?.absoluteString ?? ""
            show(webView, """
            <h2>Can't reach your SpoolBook</h2>
            <p>\(e.localizedDescription)</p>
            \(detail)
            \(MainActor.assumeIsolated { bridge.localNetwork.denied } ? "<p><b>SpoolBook isn't allowed on your local network.</b> Turn on Local Network for SpoolBook in Settings, then try again.</p><p><a href=\"#\" onclick=\"window.spoolbookNative.openSettings(); return false\">Open Settings</a></p>" : "")
            <p>Check that the computer sharing your library is on, SpoolBook is open there with sharing on, and this phone is on the same network.</p>
            <p><a href="#" onclick="window.spoolbookNative && window.spoolbookNative.open('\(retry)'); return false">Try again</a></p>
            """)
        }

        private func show(_ web: WKWebView, _ html: String) {
            web.loadHTMLString("""
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <body style="font:17px -apple-system;padding:24px;color:#333">\(html)
            <p><a href="#" onclick="window.spoolbookNative && window.spoolbookNative.forget()">Pair again</a></p></body>
            """, baseURL: nil)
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
