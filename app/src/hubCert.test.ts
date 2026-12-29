import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EXPIRING_SOON_DAYS,
  classifyCertAddress,
  classifyHubCertState,
  createLatestGuard,
  daysUntilCertExpiry,
  formatCertDate,
} from "./hubCert.pure.ts";
import type { HubCert, HubCertInfo } from "./types.ts";

const NOW_MS = Date.UTC(2026, 11, 28, 12, 0, 0);
const NOW_SEC = Math.floor(NOW_MS / 1000);
const DAY_SEC = 86_400;

function makeCert(overrides: Partial<HubCertInfo> = {}): HubCertInfo {
  return {
    names: ["prints.lan"],
    kept_by_hub: [],
    issuer: "Let's Encrypt",
    until: NOW_SEC + 60 * DAY_SEC,
    expired: false,
    ...overrides,
  };
}

describe("classifyHubCertState", () => {
  it("returns none when no certificate is set", () => {
    const status: HubCert = { set: false, addresses: [] };
    assert.equal(classifyHubCertState(status, NOW_MS), "none");
  });

  it("returns waiting when set without cert and without error (Hub off or starting)", () => {
    const status: HubCert = { set: true, addresses: [] };
    assert.equal(classifyHubCertState(status, NOW_MS), "waiting");
  });

  it("returns active when valid for 14 or more days", () => {
    const status: HubCert = {
      set: true,
      cert: makeCert({ until: NOW_SEC + EXPIRING_SOON_DAYS * DAY_SEC }),
      addresses: ["https://prints.lan"],
    };
    assert.equal(classifyHubCertState(status, NOW_MS), "active");
  });

  it("returns expiring_soon when fewer than 14 days remain", () => {
    const status: HubCert = {
      set: true,
      cert: makeCert({ until: NOW_SEC + 6 * DAY_SEC }),
      addresses: ["https://prints.lan"],
      follows: { cert: "~/certs/fullchain.pem", key: "~/certs/privkey.pem" },
    };
    assert.equal(classifyHubCertState(status, NOW_MS), "expiring_soon");
  });

  it("returns expired when cert.expired is true or until is in the past", () => {
    const byFlag: HubCert = {
      set: true,
      cert: makeCert({ until: NOW_SEC + 10 * DAY_SEC, expired: true }),
      addresses: [],
    };
    assert.equal(classifyHubCertState(byFlag, NOW_MS), "expired");

    const byTime: HubCert = {
      set: true,
      cert: makeCert({ until: NOW_SEC - 2 * DAY_SEC, expired: false }),
      addresses: [],
    };
    assert.equal(classifyHubCertState(byTime, NOW_MS), "expired");
  });

  it("returns broken when error is set without a fallback cert", () => {
    const status: HubCert = {
      set: true,
      addresses: [],
      error: "Couldn't read the key file: No such file or directory",
      follows: { cert: "~/certs/fullchain.pem", key: "~/certs/privkey.pem" },
    };
    assert.equal(classifyHubCertState(status, NOW_MS), "broken");
  });

  it("returns broken_with_fallback when both error and older cert are present", () => {
    const status: HubCert = {
      set: true,
      cert: makeCert({ until: NOW_SEC + 30 * DAY_SEC }),
      addresses: ["https://prints.lan"],
      error: "Couldn't read the renewed key file",
      follows: { cert: "~/certs/fullchain.pem", key: "~/certs/privkey.pem" },
    };
    assert.equal(classifyHubCertState(status, NOW_MS), "broken_with_fallback");
  });
});

describe("daysUntilCertExpiry", () => {
  it("computes positive days rounded up and negative/zero days when expired", () => {
    assert.equal(daysUntilCertExpiry(NOW_SEC + 6 * DAY_SEC, NOW_MS), 6);
    assert.equal(daysUntilCertExpiry(NOW_SEC + 1, NOW_MS), 1);
    assert.equal(daysUntilCertExpiry(NOW_SEC, NOW_MS), 0);
    assert.equal(daysUntilCertExpiry(NOW_SEC - 2 * DAY_SEC, NOW_MS), -2);
  });
});

describe("classifyCertAddress", () => {
  it("treats plain addresses as links and wildcard addresses as plain text", () => {
    assert.deepEqual(classifyCertAddress("https://prints.lan"), {
      address: "https://prints.lan",
      isWildcard: false,
    });
    assert.deepEqual(classifyCertAddress("https://*.shop.lan"), {
      address: "https://*.shop.lan",
      isWildcard: true,
    });
    assert.deepEqual(classifyCertAddress("https://prints.lan:8443"), {
      address: "https://prints.lan:8443",
      isWildcard: false,
    });
  });
});

describe("formatCertDate", () => {
  it("formats a Unix timestamp into a readable date", () => {
    const formatted = formatCertDate(Date.UTC(2027, 1, 27, 12, 0, 0) / 1000, "en-US");
    assert.equal(formatted, "Feb 27, 2027");
  });
});

describe("createLatestGuard (stale hubCertCheck response handling)", () => {
  it("drops an older check response after a newer check starts", async () => {
    const guard = createLatestGuard();
    const applied: string[] = [];

    let resolveFirst!: (name: string) => void;
    let resolveSecond!: (name: string) => void;

    const firstToken = guard.next();
    const firstPromise = new Promise<string>((r) => {
      resolveFirst = r;
    }).then((name) => {
      if (guard.isLatest(firstToken)) applied.push(name);
    });

    const secondToken = guard.next();
    const secondPromise = new Promise<string>((r) => {
      resolveSecond = r;
    }).then((name) => {
      if (guard.isLatest(secondToken)) applied.push(name);
    });

    resolveSecond("prints.lan");
    await secondPromise;
    resolveFirst("workshop.lan");
    await firstPromise;

    assert.deepEqual(applied, ["prints.lan"]);
  });

  it("drops in-flight checks after invalidate", () => {
    const guard = createLatestGuard();
    const token = guard.next();
    assert.equal(guard.isLatest(token), true);
    guard.invalidate();
    assert.equal(guard.isLatest(token), false);
  });
});
