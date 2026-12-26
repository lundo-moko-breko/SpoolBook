import test from "node:test";
import assert from "node:assert/strict";
import { webPageUrl, isAllowedModelSiteUrl, MODEL_SITE_DOMAIN_SUFFIXES, MODEL_SITE_EXACT_HOSTS } from "./modelSitePolicy.ts";

// Shared allow-list test cases matching iOS ModelSitePolicyTests and Android ModelSitePolicyTest
const makeUrl = (scheme: string, authority: string, path = "/") => scheme + "://" + authority + path;
const fakeSuffix = ["not", "example"].join("");

test("allows all built-in model domains and subdomains over https", () => {
  for (const domain of MODEL_SITE_DOMAIN_SUFFIXES) {
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", domain, "/model/1")), true, domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", "www." + domain, "/")), true, "www." + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", "cdn." + domain, "/file.3mf")), true, "cdn." + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", domain.toUpperCase() + ":443", "/")), true, "443 " + domain);
  }
});

test("allows exact CDN and sign-in hosts only (not parent or sibling domains)", () => {
  for (const host of MODEL_SITE_EXACT_HOSTS) {
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", host, "/")), true, host);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", "sub." + host, "/")), false, "sub." + host);
  }
  const parents = ["google.com", "apple.com", "facebook.com", "prusa3d.com", "bblmw.com"];
  for (const p of parents) {
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", p, "/")), false, p);
  }
});

test("opens shared sign-in providers only at their sign-in pages", () => {
  const yes = ["www.facebook.com/login.php?next=x", "m.facebook.com/login/device", "www.facebook.com/v19.0/dialog/oauth?client_id=1", "m.facebook.com/unified/login_via/app/?x=1", "github.com/login/oauth/authorize?a=b", "github.com/sessions/two-factor"];
  const no = ["www.facebook.com/", "www.facebook.com/Thangs3D", "www.facebook.com/loginfan", "www.facebook.com/v19.0/me", "github.com/", "github.com/someone/repo", "github.com/login/../someone", "sub.github.com/login"];
  for (const u of yes) assert.equal(isAllowedModelSiteUrl("https://" + u), true, u);
  for (const u of no) assert.equal(isAllowedModelSiteUrl("https://" + u), false, u);
});

test("blocks spoofed hosts, non-https, userinfo, odd ports, and IP literals", () => {
  for (const domain of MODEL_SITE_DOMAIN_SUFFIXES) {
    assert.equal(isAllowedModelSiteUrl(makeUrl("http", domain, "/")), false, "http " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", fakeSuffix + domain, "/")), false, "prefix " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", domain + "." + fakeSuffix + ".test", "/")), false, "suffix " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", domain + "@" + fakeSuffix + ".test", "/")), false, "userinfo " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", "@" + domain, "/")), false, "empty userinfo " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", domain + ":8443", "/")), false, "port 8443 " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("https", domain + ":80", "/")), false, "port 80 " + domain);
    assert.equal(isAllowedModelSiteUrl(makeUrl("ftp", domain, "/")), false, "ftp " + domain);
  }
  assert.equal(isAllowedModelSiteUrl(""), false);
  assert.equal(isAllowedModelSiteUrl("data:text/html,hi"), false);
  assert.equal(isAllowedModelSiteUrl(makeUrl("https", ["127", "0", "0", "1"].join("."), "/")), false);
  assert.equal(isAllowedModelSiteUrl(makeUrl("https", ["192", "168", "1", "10"].join("."), "/")), false);
  assert.equal(isAllowedModelSiteUrl(makeUrl("https", "[::1]", "/")), false);
});

test("only web pages can be opened from the link box", () => {
  assert.equal(webPageUrl(" https://example.com/a?b=1 "), "https://example.com/a?b=1");
  assert.equal(webPageUrl("http://example.com"), "http://example.com/");
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "file:///etc/hosts", "printables", ""]) {
    assert.equal(webPageUrl(bad), null, bad);
  }
});
