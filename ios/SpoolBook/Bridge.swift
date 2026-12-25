import Combine
import Network
import SwiftUI
import UIKit
import WebKit

/// What the phone read: codes (with Vision's symbology names) and the printed text in view.
struct Reading: Equatable {
    var codes: [(text: String, format: String)]
    var lines: [String]

    static func == (a: Reading, b: Reading) -> Bool {
        a.lines == b.lines && a.codes.map(\.text) == b.codes.map(\.text)
    }

    var json: [String: Any] {
        ["codes": codes.map { ["text": $0.text, "format": $0.format] }, "lines": lines]
    }
}

enum ScanMode: String, Identifiable {
    /// Barcodes and QR codes, sent to the page as each new one comes into view.
    case codes
    /// The whole label: every code and the printed text, sent when the user taps Read.
    case label
    /// One QR code (pairing).
    case qr
    var id: String { rawValue }
}

struct OneShotRequest: Identifiable {
    let id = UUID()
    let mode: ScanMode
    let done: (Reading?) -> Void
}

/// Connects the web app to the phone: the scanner panel, one-off scans, NFC, haptics.
@MainActor
final class Bridge: ObservableObject {
    /// The live scanner panel above the page, while scanning.
    @Published var panel: ScanMode?
    @Published var oneShot: OneShotRequest?
    /// A model site open in the slide-up sheet.
    @Published var site: SiteRequest?
    let forgot = PassthroughSubject<Void, Never>()
    /// Open the Hub afresh: find the address that answers now and load a new page there.
    let reconnect = PassthroughSubject<Void, Never>()
    /// Open the native Addresses management screen from the web Settings page.
    let openAddresses = PassthroughSubject<Void, Never>()
    /// Watches Wi-Fi / cellular / VPN (Tailscale) changes and tells the page, which
    /// drops requests stuck on the old network and checks the Hub again.
    private let path = NWPathMonitor()
    private var lastPath: String?
    weak var web: WKWebView?
    let localNetwork = LocalNetwork()
    let shoppingOfflineStore = ShoppingOfflineStore.shared
    /// Position reported by the web page's phone-bar spacer (in CSS pixels relative to the WebView).
    struct ConnectionButtonRoom: Equatable {
        let right: CGFloat
        let top: CGFloat
        let height: CGFloat
    }
    @Published var buttonRoom: ConnectionButtonRoom?
    /// The address the page last loaded from, saved by ContentView.
    @Published var origin: String?
    /// Last time the active server answered a probe, ping, or page load.
    @Published var lastHeardAt: Date?
    /// True while NWPathMonitor reports no usable network path.
    @Published var isOffline = false
    /// Incremented whenever the active network path changes.
    @Published var networkChangeTick = 0
    /// Background color sampled from the top of the active Hub page (for safe-area edges).
    @Published var pageColor: Color = Color(uiColor: .systemBackground)
    /// True when `pageColor` is dark enough that status-bar text should be light.
    @Published var pageColorIsDark = false
    /// Deep link queued until the Hub page finishes loading.
    private var pendingGo: (page: String, focus: String)?
    private var pageReady = false

    func openDeepLink(_ url: URL) {
        guard url.scheme?.lowercased() == "spoolbook" else { return }
        let host = url.host?.lowercased() ?? ""
        let parts = url.pathComponents.filter { $0 != "/" && !$0.isEmpty }
        if host == "printer", let id = parts.first, !id.isEmpty {
            let target = (page: "monitor", focus: id)
            if pageReady, web != nil {
                emit("spoolbook-go", ["page": target.page, "focus": target.focus])
            } else {
                pendingGo = target
            }
        }
    }

    func flushPendingGo() {
        pageReady = true
        guard let target = pendingGo else { return }
        pendingGo = nil
        emit("spoolbook-go", ["page": target.page, "focus": target.focus])
    }

    /// Made available to the page as `window.spoolbookNative`.
    static func script(token: String?) -> String {
        let t = token.map { quote($0) } ?? "null"
        return """
    (() => {
      if (window.spoolbookNative) return;
      const post = (cmd, args) => window.webkit.messageHandlers.spoolbook.postMessage(Object.assign({ cmd }, args || {}));
      window.spoolbookNative = {
        version: 1,
        connectionButton: true,
        connectionButtonRoom: (room) => post("connectionButtonRoom", { room: room || null }),
        token: \(t),
        platform: "ios",
        startScanning: (mode) => post("startScanning", { mode: mode || "codes" }),
        stopScanning: () => post("stopScanning"),
        scanOnce: (mode) => post("scanOnce", { mode: mode || "label" }),
        readTag: () => post("readTag"),
        writeTag: (job) => post("writeTag", job || {}),
        haptic: (kind) => post("haptic", { kind: kind || "success" }),
        forget: () => post("forget"),
        reconnect: () => post("reconnect"),
        saveToken: (token) => post("saveToken", { token: String(token) }),
        addresses: (urls) => post("addresses", { urls: Array.from(urls || []).map(String) }),
        openAddresses: () => post("openAddresses"),
        openSettings: () => post("openSettings"),
        copy: (text) => post("copy", { text: String(text) }),
        open: (url) => post("open", { url: String(url) }),
        openSite: (url, name) => post("openSite", { url: String(url), name: String(name || "") }),
        shoppingOfflineSaveCopy: (json) => post("shoppingOfflineSaveCopy", { json: String(json) }),
        shoppingOfflineReadQueue: () => post("shoppingOfflineReadQueue"),
        shoppingOfflineConfirmEntry: (entryId) => post("shoppingOfflineConfirmEntry", { entryId: String(entryId) }),
      };
      window.dispatchEvent(new Event("spoolbook-native"));
    })();
    """
    }

    func scanOnce(_ mode: ScanMode, done: @escaping (Reading?) -> Void) {
        oneShot = OneShotRequest(mode: mode, done: done)
    }

    /// Sends a reading from the live panel to the page.
    func send(_ reading: Reading, kind: String) {
        var detail = reading.json
        detail["kind"] = kind
        emit("spoolbook-scan", detail)
    }

    func emit(_ name: String, _ detail: Any?) {
        guard let web else { return }
        let data = (try? JSONSerialization.data(withJSONObject: detail ?? NSNull(), options: [.fragmentsAllowed])) ?? Data("null".utf8)
        let json = String(decoding: data, as: UTF8.self)
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent(\(Self.quote(name)), { detail: \(json) }))")
    }

    func stopPanel() {
        guard panel != nil else { return }
        panel = nil
        emit("spoolbook-scan-stop", nil)
    }

    func watchNetwork() {
        path.pathUpdateHandler = { [weak self] p in
            let offline = p.status != .satisfied
            let sig = "\(p.status)|" + p.availableInterfaces.map { "\($0.type)\($0.name)" }.joined(separator: ",")
            DispatchQueue.main.async {
                guard let self else { return }
                self.isOffline = offline
                defer { self.lastPath = sig }
                guard let was = self.lastPath, was != sig else { return }
                netLog.notice("network changed: \(sig, privacy: .public)")
                self.networkChangeTick += 1
                self.emit("spoolbook-network", ["reason": "network"])
            }
        }
        path.start(queue: DispatchQueue(label: "app.spoolbook.path"))
    }

    /// Removes a single server's pin, token, record, and isolated web storage.
    func forgetServer(id: String) {
        HubTrust.forget(serverId: id)
        TokenStore.clear(serverId: id)
        ServerStore.removeServer(id: id)
        HubWebStorage.clear(serverId: id)
        shoppingOfflineStore.removeServer(serverId: id)
        panel = nil
        origin = nil
        lastHeardAt = nil
        buttonRoom = nil
        if ServerStore.activeServerId == nil || ServerStore.servers().isEmpty {
            site = nil
        }
        forgot.send()
    }

    func forget() {
        if let activeId = ServerStore.activeServerId {
            forgetServer(id: activeId)
            return
        }
        HubTrust.forgetAll()
        TokenStore.clear()
        HubAddresses.clear()
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        shoppingOfflineStore.resetAll()
        panel = nil
        origin = nil
        lastHeardAt = nil
        buttonRoom = nil
        forgot.send()
    }

    func haptic(_ kind: String) {
        switch kind {
        case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
        case "tap": UIImpactFeedbackGenerator(style: .light).impactOccurred()
        default: UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
    }

    /// A call from the page; the reply resolves its promise.
    /// `serverId` is bound to the WebView that sent the message so a late call
    /// after switching servers never mutates the newly active server.
    func handle(_ body: [String: Any], serverId: String? = nil, sourceOrigin: String? = nil, isMainFrame: Bool = false, reply: @escaping (Any?, String?) -> Void) {
        let cmd = body["cmd"] as? String ?? ""
        let targetServerId = serverId ?? ServerStore.activeServerId
        switch cmd {
        case "startScanning":
            guard Scanner.available else { return reply(nil, Scanner.unavailableReason) }
            panel = ScanMode(rawValue: body["mode"] as? String ?? "codes") ?? .codes
            reply(true, nil)
        case "stopScanning":
            panel = nil
            reply(true, nil)
        case "scanOnce":
            guard Scanner.available else { return reply(nil, Scanner.unavailableReason) }
            let mode = ScanMode(rawValue: body["mode"] as? String ?? "label") ?? .label
            scanOnce(mode) { reply($0?.json ?? NSNull(), nil) }
        case "readTag":
            TagReader.shared.read { result in
                switch result {
                case .success(let tag): reply(tag, nil)
                case .failure(let e): reply(nil, e.localizedDescription)
                }
            }
        case "writeTag":
            var job = TagReader.WriteJob()
            job.expectUid = body["expectUid"] as? String
            job.ndef = (body["ndef"] as? String).flatMap { Data(base64Encoded: $0) }
            job.pages = (body["pages"] as? String).flatMap { Data(base64Encoded: $0) }
            job.startPage = body["startPage"] as? Int ?? 4
            TagReader.shared.write(job) { result in
                switch result {
                case .success(let tag): reply(tag, nil)
                case .failure(let e): reply(nil, e.localizedDescription)
                }
            }
        case "haptic":
            haptic(body["kind"] as? String ?? "success")
            reply(true, nil)
        case "saveToken":
            if let t = body["token"] as? String, !t.isEmpty, let targetServerId {
                ServerStore.saveToken(t, serverId: targetServerId)
            }
            reply(true, nil)
        case "addresses":
            HubAddresses.addLearned(body["urls"] as? [String] ?? [], serverId: targetServerId)
            reply(true, nil)
        case "openAddresses":
            openAddresses.send()
            reply(true, nil)
        case "openSettings":
            if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
            reply(true, nil)
        case "copy":
            UIPasteboard.general.string = body["text"] as? String ?? ""
            reply(true, nil)
        case "open":
            // Back to the Hub from an error page (which has no address of its own).
            if let url = URL(string: body["url"] as? String ?? ""), url.scheme == "https" { web?.load(URLRequest(url: url)) }
            reply(true, nil)
        case "openSite":
            guard let url = URL(string: body["url"] as? String ?? ""), url.scheme == "https" || url.scheme == "http" else {
                return reply(nil, "That isn't a web address.")
            }
            let name = (body["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? url.host ?? "Model site"
            site = SiteRequest(url: url, name: name)
            reply(true, nil)
        case "connectionButtonRoom":
            if let dict = body["room"] as? [String: Any],
               let right = (dict["right"] as? NSNumber)?.doubleValue,
               let top = (dict["top"] as? NSNumber)?.doubleValue,
               let height = (dict["height"] as? NSNumber)?.doubleValue {
                buttonRoom = ConnectionButtonRoom(right: CGFloat(right), top: CGFloat(top), height: CGFloat(height))
            } else {
                buttonRoom = nil
            }
            reply(true, nil)
        case "reconnect":
            netLog.notice("reconnect asked by the page")
            reconnect.send()
            reply(true, nil)
        case "shoppingOfflineSaveCopy":
            let expected = origin ?? targetServerId.flatMap { ServerStore.server(id: $0)?.addresses.first } ?? ""
            let ok: Bool
            if let targetServerId, !expected.isEmpty {
                ok = shoppingOfflineStore.saveCopy(
                    serverId: targetServerId,
                    expectedOrigin: expected,
                    sourceOrigin: sourceOrigin,
                    isMainFrame: isMainFrame,
                    json: body["json"] as? String ?? ""
                )
            } else {
                ok = false
            }
            reply(ok, nil)
        case "shoppingOfflineReadQueue":
            let expectedRead = origin ?? targetServerId.flatMap { ServerStore.server(id: $0)?.addresses.first } ?? ""
            if let targetServerId, isMainFrame,
               let normExpected = ShoppingOfflineStore.normalizeOrigin(expectedRead),
               let normActual = ShoppingOfflineStore.normalizeOrigin(sourceOrigin),
               normExpected == normActual {
                reply(shoppingOfflineStore.readQueue(serverId: targetServerId), nil)
            } else {
                reply("[]", nil)
            }
        case "shoppingOfflineConfirmEntry":
            let expectedConfirm = origin ?? targetServerId.flatMap { ServerStore.server(id: $0)?.addresses.first } ?? ""
            let entryId = body["entryId"] as? String ?? ""
            if let targetServerId, isMainFrame, !entryId.isEmpty,
               let normExpected = ShoppingOfflineStore.normalizeOrigin(expectedConfirm),
               let normActual = ShoppingOfflineStore.normalizeOrigin(sourceOrigin),
               normExpected == normActual {
                reply(shoppingOfflineStore.confirmEntry(serverId: targetServerId, entryId: entryId), nil)
            } else {
                reply(false, nil)
            }
        case "forget":
            if let targetServerId {
                forgetServer(id: targetServerId)
            } else {
                forget()
            }
            reply(true, nil)
        default:
            reply(nil, "SpoolBook for iPhone doesn't know \(cmd) yet. Update the app.")
        }
    }

    static func quote(_ s: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: s, options: [.fragmentsAllowed])) ?? Data("\"\"".utf8)
        return String(decoding: data, as: UTF8.self)
    }
}
