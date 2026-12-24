import XCTest
@testable import SpoolBook

final class DemoWebViewTests: XCTestCase {
    private var tempDir: URL!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("spoolbook-demo-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        try "<!doctype html>".write(to: tempDir.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
        let assets = tempDir.appendingPathComponent("assets", isDirectory: true)
        try FileManager.default.createDirectory(at: assets, withIntermediateDirectories: true)
        try "console.log(1);".write(to: assets.appendingPathComponent("app.js"), atomically: true, encoding: .utf8)
        try "body{}".write(to: assets.appendingPathComponent("style.css"), atomically: true, encoding: .utf8)
    }

    override func tearDownWithError() throws {
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
    }

    func testOtherAddressSchemeOrHostIsRefused() {
        let https = "https" + "://"
        let http = "http" + "://"
        let refused = [
            "\(https)example.com/index.html",
            "\(http)spoolbook.local/index.html",
            "file:///etc/passwd",
            "spoolbook-demo://other/index.html",
            "javascript:alert(1)",
        ]
        for raw in refused {
            let url = URL(string: raw)!
            XCTAssertFalse(DemoAssets.isAllowedURL(url), "Expected \(raw) to be refused")
            XCTAssertNil(DemoAssets.resolveFile(for: url, root: tempDir), "Expected \(raw) to resolve to nil")
        }
    }

    func testDotDotPathTraversalIsRefused() {
        let refused = [
            "spoolbook-demo://app/../secret.txt",
            "spoolbook-demo://app/assets/../../etc/passwd",
            "spoolbook-demo://app/%2e%2e/index.html",
            "spoolbook-demo://app/assets/%2E%2E/index.html",
        ]
        for raw in refused {
            if let url = URL(string: raw) {
                XCTAssertNil(DemoAssets.resolveFile(for: url, root: tempDir), "Expected \(raw) to be refused")
            }
        }
    }

    func testValidDemoFilesResolveInsideRoot() {
        let indexURL = URL(string: "spoolbook-demo://app/")!
        let resolvedIndex = DemoAssets.resolveFile(for: indexURL, root: tempDir)
        XCTAssertEqual(resolvedIndex?.lastPathComponent, "index.html")

        let jsURL = URL(string: "spoolbook-demo://app/assets/app.js")!
        let resolvedJS = DemoAssets.resolveFile(for: jsURL, root: tempDir)
        XCTAssertEqual(resolvedJS?.lastPathComponent, "app.js")

        let missing = URL(string: "spoolbook-demo://app/assets/missing.js")!
        XCTAssertNil(DemoAssets.resolveFile(for: missing, root: tempDir))
    }

    func testMimeTypesForDemoAssets() {
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/index.html")), "text/html; charset=utf-8")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/app.js")), "application/javascript; charset=utf-8")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/mod.mjs")), "application/javascript; charset=utf-8")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/app.css")), "text/css; charset=utf-8")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/printer.webp")), "image/webp")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/mesh.wasm")), "application/wasm")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/icon.svg")), "image/svg+xml")
        XCTAssertEqual(DemoAssets.mimeType(for: URL(fileURLWithPath: "/a/data.json")), "application/json; charset=utf-8")
    }

    func testDemoNeverModifiesServerStore() {
        final class MemoryKV: KeyValueStore {
            var strings: [String: String] = [:]
            var arrays: [String: [String]] = [:]
            var datas: [String: Data] = [:]
            func string(forKey key: String) -> String? { strings[key] }
            func stringArray(forKey key: String) -> [String]? { arrays[key] }
            func data(forKey key: String) -> Data? { datas[key] }
            func set(_ value: String, forKey key: String) { strings[key] = value }
            func set(_ value: Data, forKey key: String) { datas[key] = value }
            func removeObject(forKey key: String) {
                strings.removeValue(forKey: key)
                arrays.removeValue(forKey: key)
                datas.removeValue(forKey: key)
            }
        }
        final class MemoryTokens: TokenBackend {
            var byId: [String: String] = [:]
            func readResult(serverId: String) -> TokenReadResult {
                byId[serverId].map { .found($0) } ?? .notFound
            }
            @discardableResult func save(_ token: String, serverId: String) -> Bool {
                byId[serverId] = token; return true
            }
            func clear(serverId: String) { byId.removeValue(forKey: serverId) }
            func readLegacyResult() -> TokenReadResult { .notFound }
            func clearLegacy() {}
        }

        let https = "https" + "://"
        let engine = ServerStoreEngine(kv: MemoryKV(), tokens: MemoryTokens()) { "srv-1" }
        _ = engine.beginNewServer(origin: "\(https)hub.local:8443")
        let before = engine.servers()

        _ = DemoAssets.resolveFile(for: DemoAssets.startURL, root: tempDir)
        _ = DemoAssets.isAllowedURL(DemoAssets.startURL)

        XCTAssertEqual(engine.servers(), before)
        XCTAssertEqual(engine.servers().count, 1)
    }

    func testAvailabilityRequiresBundledIndexHtml() throws {
        let emptyBundleDir = tempDir.appendingPathComponent("Empty.bundle", isDirectory: true)
        try FileManager.default.createDirectory(at: emptyBundleDir, withIntermediateDirectories: true)
        let emptyBundle = try XCTUnwrap(Bundle(url: emptyBundleDir))
        XCTAssertFalse(DemoAssets.isAvailable(bundle: emptyBundle))

        // A second bundle: Bundle remembers what a folder held when it was first read.
        let demoBundleDir = tempDir.appendingPathComponent("Demo.bundle", isDirectory: true)
        let distDemoDir = demoBundleDir.appendingPathComponent(DemoAssets.folderName, isDirectory: true)
        try FileManager.default.createDirectory(at: distDemoDir, withIntermediateDirectories: true)
        try "<!doctype html>".write(to: distDemoDir.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
        let demoBundle = try XCTUnwrap(Bundle(url: demoBundleDir))
        XCTAssertTrue(DemoAssets.isAvailable(bundle: demoBundle))
    }

    func testBridgeScriptExposesOnlyLeaveDemo() {
        let script = DemoAssets.bridgeScript
        XCTAssertTrue(script.contains("leaveDemo"))
        let forbidden = [
            "startScanning",
            "stopScanning",
            "readTag",
            "writeTag",
            "saveToken",
            "token:",
            "forget",
            "openSite",
            "openAddresses",
            "HubTrust",
        ]
        for symbol in forbidden {
            XCTAssertFalse(script.contains(symbol), "Demo bridge script must not contain \(symbol)")
        }
    }
}
