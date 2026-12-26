import XCTest
@testable import SpoolBook

final class ModelSitePolicyTests: XCTestCase {
    // Shared allow-list test cases matching Android ModelSitePolicyTest and web modelSitePolicy.test.ts
    private static func makeURL(_ scheme: String, _ authority: String, _ path: String = "/") -> String {
        "\(scheme)://\(authority)\(path)"
    }

    private let fakeSuffix = "not" + "example"

    func testAllowsBuiltInModelDomainsAndSubdomainsOverHttps() {
        for domain in ModelSitePolicy.domainSuffixes {
            XCTAssertTrue(ModelSitePolicy.isAllowed(Self.makeURL("https", domain, "/model/1")), domain)
            XCTAssertTrue(ModelSitePolicy.isAllowed(Self.makeURL("https", "www." + domain, "/")), "www." + domain)
            XCTAssertTrue(ModelSitePolicy.isAllowed(Self.makeURL("https", "cdn." + domain, "/file.3mf")), "cdn." + domain)
            XCTAssertTrue(ModelSitePolicy.isAllowed(Self.makeURL("https", domain.uppercased() + ":443", "/")), "443 " + domain)
        }
    }

    func testAllowsExactCDNAndSignInHostsOnly() {
        for host in ModelSitePolicy.exactHosts {
            XCTAssertTrue(ModelSitePolicy.isAllowed(Self.makeURL("https", host, "/")), host)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", "sub." + host, "/")), "sub." + host)
        }
        let parents = ["google.com", "apple.com", "facebook.com", "prusa3d.com", "bblmw.com"]
        for parent in parents {
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", parent, "/")), parent)
        }
    }

    func testBlocksSpoofedNonHttpsUserinfoOddPortsAndIPLiterals() {
        for domain in ModelSitePolicy.domainSuffixes {
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("http", domain, "/")), "http " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", fakeSuffix + domain, "/")), "prefix " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", domain + "." + fakeSuffix + ".test", "/")), "suffix " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", domain + "@" + fakeSuffix + ".test", "/")), "userinfo " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", "@" + domain, "/")), "empty userinfo " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", domain + ":8443", "/")), "port 8443 " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", domain + ":80", "/")), "port 80 " + domain)
            XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("ftp", domain, "/")), "ftp " + domain)
        }
        XCTAssertFalse(ModelSitePolicy.isAllowed(""))
        XCTAssertFalse(ModelSitePolicy.isAllowed("data:text/html,hi"))
        XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", ["127", "0", "0", "1"].joined(separator: "."), "/")))
        XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", ["192", "168", "1", "10"].joined(separator: "."), "/")))
        XCTAssertFalse(ModelSitePolicy.isAllowed(Self.makeURL("https", "[::1]", "/")))
    }

    func testDownloadPolicy() {
        let allowedPage = URL(string: Self.makeURL("https", "www.printables.com", "/model/123/files"))
        let blockedPage = URL(string: Self.makeURL("https", fakeSuffix + ".test", "/page"))

        XCTAssertTrue(ModelSitePolicy.isDownloadAllowed(downloadURL: URL(string: Self.makeURL("https", "files.printables.com", "/a.3mf")), fromPage: allowedPage))
        XCTAssertTrue(ModelSitePolicy.isDownloadAllowed(downloadURL: URL(string: "blob:" + Self.makeURL("https", "www.printables.com", "/abc-123")), fromPage: allowedPage))
        XCTAssertTrue(ModelSitePolicy.isDownloadAllowed(downloadURL: URL(string: "data:application/octet-stream;base64,AA=="), fromPage: allowedPage))
        // A site's storage host is fine when the download starts on an allowed page, but only over HTTPS.
        let stored = URL(string: Self.makeURL("https", "storage." + fakeSuffix + ".test", "/a.STL?sig=1"))
        XCTAssertTrue(ModelSitePolicy.isDownloadAllowed(downloadURL: stored, fromPage: allowedPage))
        XCTAssertTrue(ModelSitePolicy.isModelFileLink(stored, fromPage: allowedPage))
        XCTAssertFalse(ModelSitePolicy.isModelFileLink(stored, fromPage: blockedPage))
        XCTAssertFalse(ModelSitePolicy.isModelFileLink(URL(string: Self.makeURL("https", "storage." + fakeSuffix + ".test", "/a?file=a.stl")), fromPage: allowedPage))
        XCTAssertFalse(ModelSitePolicy.isDownloadAllowed(downloadURL: URL(string: Self.makeURL("http", "storage." + fakeSuffix + ".test", "/a.stl")), fromPage: allowedPage))
        XCTAssertFalse(ModelSitePolicy.isDownloadAllowed(downloadURL: URL(string: Self.makeURL("https", "files.printables.com", "/a.3mf")), fromPage: blockedPage))
        XCTAssertFalse(ModelSitePolicy.isDownloadAllowed(downloadURL: URL(string: "blob:" + Self.makeURL("https", fakeSuffix + ".test", "/abc")), fromPage: blockedPage))
    }

    func testSharedSignInProvidersOpenOnlyAtTheirSignInPages() {
        for u in ["www.facebook.com/login.php?next=x", "m.facebook.com/login/device", "www.facebook.com/v19.0/dialog/oauth?client_id=1", "m.facebook.com/unified/login_via/app/?x=1", "github.com/login/oauth/authorize?a=b", "github.com/sessions/two-factor"] { XCTAssertTrue(ModelSitePolicy.isAllowed("https://" + u), u) }
        for u in ["www.facebook.com/", "www.facebook.com/Thangs3D", "www.facebook.com/loginfan", "www.facebook.com/v19.0/me", "github.com/", "github.com/someone/repo", "github.com/login/../someone", "github.com/login/%2e%2e/someone", "sub.github.com/login"] { XCTAssertFalse(ModelSitePolicy.isAllowed("https://" + u), u) }
    }
}
