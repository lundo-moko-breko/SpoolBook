import SwiftUI
import UIKit
import WebKit

/// Isolated asset resolution for the offline Shopping screen on iOS.
enum ShoppingOfflineAssets {
    static let scheme = "spoolbook-offline"
    static let host = "app"
    static let bundleFolder = "dist-shopping-offline"
    static let startURL = URL(string: "\(scheme)://\(host)/offline-shopping.html")!

    static func isAvailable() -> Bool {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent(bundleFolder) else {
            return false
        }
        return FileManager.default.fileExists(atPath: root.appendingPathComponent("offline-shopping.html").path)
    }

    static func resolveFile(for url: URL?) -> URL? {
        guard let url,
              url.scheme?.lowercased() == scheme,
              url.host?.lowercased() == host,
              let root = Bundle.main.resourceURL?.appendingPathComponent(bundleFolder).standardizedFileURL else {
            return nil
        }
        let rawPath = url.path
        if rawPath.contains("..") || rawPath.contains("\\") || rawPath.contains("\0") { return nil }
        let rel = rawPath.hasPrefix("/") ? String(rawPath.dropFirst()) : rawPath
        let name = rel.isEmpty ? "offline-shopping.html" : rel
        let candidate = root.appendingPathComponent(name).standardizedFileURL
        guard candidate.path.hasPrefix(root.path + "/") || candidate.path == root.path else {
            return nil
        }
        return FileManager.default.fileExists(atPath: candidate.path) ? candidate : nil
    }

    static func mimeType(for path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": return "text/html"
        case "js", "mjs": return "application/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }

    /// Restricted bridge exposing ONLY: readCopy, readQueue, saveEntry, scanOnce, copyText, leave, openLiveShopping, getHubBack.
    static let bridgeScript = """
    (function() {
      function send(cmd, payload) {
        return window.webkit.messageHandlers.spoolbookOffline.postMessage({ cmd: cmd, payload: payload });
      }
      var api = Object.freeze({
        readCopy: function() { return send("readCopy", null).then(function(v) { return v || ""; }); },
        readQueue: function() { return send("readQueue", null).then(function(v) { return v == null ? "null" : v; }); },
        saveEntry: function(entryJson) { return send("saveEntry", entryJson).then(function(v) { return v === true; }); },
        scanOnce: function() { return send("scanOnce", null); },
        copyText: function(text) { return send("copyText", text).then(function(v) { return v === true; }); },
        leave: function() { send("leave", null); },
        openLiveShopping: function() { send("openLiveShopping", null); },
        getHubBack: function() { return send("getHubBack", null).then(function(v) { return v === true; }); }
      });
      Object.defineProperty(window, "spoolbookOffline", {
        value: api,
        writable: false,
        configurable: false
      });
    })();
    """

    /// Blocks all external network loads inside the offline Shopping WebView.
    static let blockNetworkRules = """
    [
      { "trigger": { "url-filter": "^https?://" }, "action": { "type": "block" } },
      { "trigger": { "url-filter": "^wss?://" }, "action": { "type": "block" } }
    ]
    """
}

private final class ShoppingOfflineSchemeHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let fileURL = ShoppingOfflineAssets.resolveFile(for: urlSchemeTask.request.url),
              let data = try? Data(contentsOf: fileURL) else {
            let resp = HTTPURLResponse(
                url: urlSchemeTask.request.url ?? ShoppingOfflineAssets.startURL,
                statusCode: 404,
                httpVersion: nil,
                headerFields: ["Cache-Control": "no-store"]
            )!
            urlSchemeTask.didReceive(resp)
            urlSchemeTask.didReceive(Data())
            urlSchemeTask.didFinish()
            return
        }
        let resp = HTTPURLResponse(
            url: urlSchemeTask.request.url ?? ShoppingOfflineAssets.startURL,
            statusCode: 200,
            httpVersion: nil,
            headerFields: [
                "Content-Type": "\(ShoppingOfflineAssets.mimeType(for: fileURL.path)); charset=utf-8",
                "Cache-Control": "no-store",
            ]
        )!
        urlSchemeTask.didReceive(resp)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

/// Isolated offline Shopping WebView: non-persistent data store, custom scheme, external network blocked,
/// restricted JS bridge with zero Hub token.
struct ShoppingOfflineWebView: UIViewRepresentable {
    let serverId: String
    let store: ShoppingOfflineStore
    let hubBack: Bool
    let onEdgeColor: (EdgeColor) -> Void
    let onScanOnce: (@escaping (String?) -> Void) -> Void
    let onLeave: () -> Void
    let onOpenLiveShopping: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            serverId: serverId,
            store: store,
            onScanOnce: onScanOnce,
            onLeave: onLeave,
            onOpenLiveShopping: onOpenLiveShopping
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(ShoppingOfflineSchemeHandler(), forURLScheme: ShoppingOfflineAssets.scheme)
        let ucc = config.userContentController
        ucc.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "spoolbookOffline")
        ucc.addUserScript(WKUserScript(
            source: ShoppingOfflineAssets.bridgeScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        let web = PageWebView(frame: .zero, configuration: config)
        web.onEdgeColor = onEdgeColor
        web.navigationDelegate = context.coordinator
        web.scrollView.contentInsetAdjustmentBehavior = .automatic
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "spoolbook_shopping_offline_block_net",
            encodedContentRuleList: ShoppingOfflineAssets.blockNetworkRules
        ) { list, _ in
            if let list {
                web.configuration.userContentController.add(list)
            }
            web.load(URLRequest(url: ShoppingOfflineAssets.startURL))
        }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let changed = context.coordinator.currentHubBack != hubBack
        context.coordinator.currentHubBack = hubBack
        if changed {
            let onlineJs = hubBack ? "true" : "false"
            web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('spoolbook-hub-back', { detail: { online: \(onlineJs) } }));")
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
        let serverId: String
        let store: ShoppingOfflineStore
        let onScanOnce: (@escaping (String?) -> Void) -> Void
        let onLeave: () -> Void
        let onOpenLiveShopping: () -> Void
        var currentHubBack = false

        init(
            serverId: String,
            store: ShoppingOfflineStore,
            onScanOnce: @escaping (@escaping (String?) -> Void) -> Void,
            onLeave: @escaping () -> Void,
            onOpenLiveShopping: @escaping () -> Void
        ) {
            self.serverId = serverId
            self.store = store
            self.onScanOnce = onScanOnce
            self.onLeave = onLeave
            self.onOpenLiveShopping = onOpenLiveShopping
        }

        func userContentController(
            _ ucc: WKUserContentController,
            didReceive message: WKScriptMessage,
            replyHandler: @escaping (Any?, String?) -> Void
        ) {
            guard message.frameInfo.isMainFrame,
                  message.frameInfo.securityOrigin.protocol.lowercased() == ShoppingOfflineAssets.scheme,
                  message.frameInfo.securityOrigin.host.lowercased() == ShoppingOfflineAssets.host,
                  let body = message.body as? [String: Any],
                  let cmd = body["cmd"] as? String else {
                replyHandler(nil, "Blocked")
                return
            }
            switch cmd {
            case "readCopy":
                replyHandler(store.readCopy(serverId: serverId) ?? "", nil)
            case "readQueue":
                replyHandler(store.readQueue(serverId: serverId), nil)
            case "saveEntry":
                let payload = body["payload"] as? String ?? ""
                replyHandler(store.enqueueEntry(serverId: serverId, entryJson: payload), nil)
            case "copyText":
                UIPasteboard.general.string = body["payload"] as? String ?? ""
                replyHandler(true, nil)
            case "scanOnce":
                onScanOnce { json in
                    if let json, let data = json.data(using: .utf8),
                       let obj = try? JSONSerialization.jsonObject(with: data) {
                        replyHandler(obj, nil)
                    } else {
                        replyHandler(NSNull(), nil)
                    }
                }
            case "leave":
                onLeave()
                replyHandler(true, nil)
            case "openLiveShopping":
                onOpenLiveShopping()
                replyHandler(true, nil)
            case "getHubBack":
                replyHandler(currentHubBack, nil)
            default:
                replyHandler(nil, "Unknown command")
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if let url = navigationAction.request.url,
               url.scheme?.lowercased() == ShoppingOfflineAssets.scheme,
               url.host?.lowercased() == ShoppingOfflineAssets.host {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
        }
    }
}
