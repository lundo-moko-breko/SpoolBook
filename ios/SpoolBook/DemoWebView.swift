import Foundation
import SwiftUI
import WebKit

/// Pure asset resolution, MIME lookup, and isolation rules for the bundled offline demo.
/// Does not reference `HubWebView`, `Bridge`, `HubTrust`, `ServerStore`, or `TokenStore`.
enum DemoAssets {
    static let scheme = "spoolbook-demo"
    static let host = "app"
    static let folderName = "dist-demo"
    static let startURL = URL(string: "spoolbook-demo://app/")!
    static let messageHandlerName = "spoolbookDemo"
    static let contentRuleIdentifier = "app.spoolbook.phone.demo.block-network"

    /// Blocks all external network protocols (http, https, ws, wss) inside the demo WKWebView.
    static let blockNetworkRuleListJSON = """
    [
      {
        "trigger": { "url-filter": "^https?://.*" },
        "action": { "type": "block" }
      },
      {
        "trigger": { "url-filter": "^wss?://.*" },
        "action": { "type": "block" }
      }
    ]
    """

    /// Minimal bridge injected at document start: exposes ONLY `leaveDemo()`.
    /// No token, no scanner, no NFC, no addresses, no site sheet, no real Bridge.
    static let bridgeScript = """
    (function() {
      var api = Object.freeze({
        leaveDemo: function() {
          try {
            if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(messageHandlerName)) {
              window.webkit.messageHandlers.\(messageHandlerName).postMessage("leaveDemo");
            }
          } catch (_) {}
          return Promise.resolve(true);
        }
      });
      Object.defineProperty(window, "spoolbookNative", {
        value: api,
        writable: false,
        configurable: false
      });
    })();
    """

    /// Returns the bundled `dist-demo` directory URL if `index.html` is present inside it.
    static func rootDirectory(bundle: Bundle = .main) -> URL? {
        guard let index = bundle.url(forResource: "index", withExtension: "html", subdirectory: folderName) else {
            return nil
        }
        return index.deletingLastPathComponent().standardizedFileURL
    }

    /// True only when the offline demo files are bundled in the app.
    static func isAvailable(bundle: Bundle = .main) -> Bool {
        rootDirectory(bundle: bundle) != nil
    }

    /// True only for `spoolbook-demo://app/...` URLs.
    static func isAllowedURL(_ url: URL) -> Bool {
        url.scheme?.lowercased() == scheme && url.host?.lowercased() == host
    }

    /// Resolves a demo URL to a regular file strictly inside `root`, refusing `..`, backslashes,
    /// other schemes/hosts, and missing files.
    static func resolveFile(for url: URL, root: URL) -> URL? {
        guard isAllowedURL(url) else { return nil }
        let rawPath = url.path
        if rawPath.contains("\0") || rawPath.contains("\\") { return nil }
        if url.absoluteString.contains("..") || rawPath.contains("..") { return nil }

        let relative: String
        if rawPath.isEmpty || rawPath == "/" {
            relative = "index.html"
        } else {
            relative = String(rawPath.drop(while: { $0 == "/" }))
        }
        if relative.isEmpty || relative.contains("..") || relative.contains("\\") { return nil }

        let segments = relative.split(separator: "/", omittingEmptySubsequences: false)
        if segments.contains("..") || segments.contains(".") || segments.contains("") { return nil }

        let standardizedRoot = root.standardizedFileURL
        let rootPath = standardizedRoot.path.hasSuffix("/")
            ? standardizedRoot.path
            : standardizedRoot.path + "/"
        let candidate = standardizedRoot.appendingPathComponent(relative).standardizedFileURL
        guard candidate.path.hasPrefix(rootPath) else { return nil }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir),
              !isDir.boolValue else {
            return nil
        }
        return candidate
    }

    static func mimeType(for url: URL) -> String {
        switch url.pathExtension.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "wasm": return "application/wasm"
        case "json": return "application/json; charset=utf-8"
        case "woff2": return "font/woff2"
        case "ico": return "image/x-icon"
        default: return "application/octet-stream"
        }
    }
}

/// Custom URL scheme handler serving only files inside the bundled demo directory.
final class DemoSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: URL

    init(root: URL) {
        self.root = root.standardizedFileURL
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            respond404(url: DemoAssets.startURL, task: urlSchemeTask)
            return
        }
        guard let fileURL = DemoAssets.resolveFile(for: url, root: root),
              let data = try? Data(contentsOf: fileURL) else {
            respond404(url: url, task: urlSchemeTask)
            return
        }
        let mime = DemoAssets.mimeType(for: fileURL)
        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": String(data.count),
            "Cache-Control": "no-store",
        ]
        if let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) {
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        } else {
            respond404(url: url, task: urlSchemeTask)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Synchronous local file reads complete immediately.
    }

    private func respond404(url: URL, task: WKURLSchemeTask) {
        let body = Data("Not found".utf8)
        let response = HTTPURLResponse(
            url: url,
            statusCode: 404,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Length": String(body.count),
            ]
        )!
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }
}

/// Isolated offline demo screen. Compiles the network-blocking WKContentRuleList first;
/// if rule compilation fails, the demo WKWebView is never opened.
struct DemoWebView: View {
    let onLeave: () -> Void
    var onEdgeColor: (EdgeColor) -> Void = { _ in }

    @State private var ruleList: WKContentRuleList?
    @State private var ruleError: String?

    var body: some View {
        Group {
            if let root = DemoAssets.rootDirectory() {
                if let ruleList {
                    DemoWebViewRepresentable(root: root, ruleList: ruleList, onLeave: onLeave, onEdgeColor: onEdgeColor)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(.systemBackground))
                } else if let ruleError {
                    VStack(spacing: 16) {
                        Text("Could not start the demo")
                            .font(.headline)
                        Text(ruleError)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 24)
                        Button("Leave the demo", action: onLeave)
                            .buttonStyle(.borderedProminent)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(.systemBackground))
                } else {
                    ProgressView("Starting demo…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(.systemBackground))
                }
            } else {
                VStack(spacing: 16) {
                    Text("Demo files are not bundled in this build.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Button("Leave the demo", action: onLeave)
                        .buttonStyle(.borderedProminent)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(.systemBackground))
            }
        }
        .task {
            await compileRules()
        }
    }

    @MainActor
    private func compileRules() async {
        guard ruleList == nil, ruleError == nil else { return }
        guard let store = WKContentRuleListStore.default() else {
            ruleError = "Network-blocking rules could not be initialized."
            return
        }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            store.compileContentRuleList(
                forIdentifier: DemoAssets.contentRuleIdentifier,
                encodedContentRuleList: DemoAssets.blockNetworkRuleListJSON
            ) { compiled, error in
                DispatchQueue.main.async {
                    if let compiled {
                        self.ruleList = compiled
                    } else {
                        self.ruleError = error?.localizedDescription ?? "Network-blocking rules could not be compiled."
                    }
                    continuation.resume()
                }
            }
        }
    }
}

private struct DemoWebViewRepresentable: UIViewRepresentable {
    let root: URL
    let ruleList: WKContentRuleList
    let onLeave: () -> Void
    let onEdgeColor: (EdgeColor) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onLeave: onLeave)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.setURLSchemeHandler(DemoSchemeHandler(root: root), forURLScheme: DemoAssets.scheme)

        let ucc = config.userContentController
        ucc.add(ruleList)
        ucc.add(context.coordinator, name: DemoAssets.messageHandlerName)
        ucc.addUserScript(
            WKUserScript(
                source: DemoAssets.bridgeScript,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )

        let web = PageWebView(frame: .zero, configuration: config)
        web.onEdgeColor = onEdgeColor
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false
        web.scrollView.contentInsetAdjustmentBehavior = .automatic
        web.load(URLRequest(url: DemoAssets.startURL))
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: DemoAssets.messageHandlerName)
        uiView.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let onLeave: () -> Void

        init(onLeave: @escaping () -> Void) {
            self.onLeave = onLeave
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == DemoAssets.messageHandlerName,
                  let cmd = message.body as? String,
                  cmd == "leaveDemo" else {
                return
            }
            DispatchQueue.main.async { [onLeave] in
                onLeave()
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url, DemoAssets.isAllowedURL(url) else {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            // Never open new windows or external browsers from the demo.
            return nil
        }

        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            // Refuse camera and microphone in the demo.
            decisionHandler(.deny)
        }
    }
}
