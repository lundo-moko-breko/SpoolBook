import type { HubCert } from "./types";

export const EXPIRING_SOON_DAYS = 14;
const MS_PER_DAY = 86_400_000;

export type HubCertState =
  | "none"
  | "waiting"
  | "active"
  | "expiring_soon"
  | "expired"
  | "broken_with_fallback"
  | "broken";

export interface CertAddressEntry {
  address: string;
  isWildcard: boolean;
}

/** Whole days remaining until `untilUnixSec` (rounded up; 0 or negative if expired). */
export function daysUntilCertExpiry(untilUnixSec: number, nowMs = Date.now()): number {
  const remainingMs = untilUnixSec * 1000 - nowMs;
  if (remainingMs <= 0) return Math.floor(remainingMs / MS_PER_DAY);
  return Math.ceil(remainingMs / MS_PER_DAY);
}

/** Classify the Hub's certificate status into a single display state. */
export function classifyHubCertState(status: HubCert, nowMs = Date.now()): HubCertState {
  if (!status.set) return "none";
  if (status.error) {
    return status.cert ? "broken_with_fallback" : "broken";
  }
  if (!status.cert) return "waiting";
  const remainingMs = status.cert.until * 1000 - nowMs;
  if (status.cert.expired || remainingMs <= 0) return "expired";
  if (remainingMs < EXPIRING_SOON_DAYS * MS_PER_DAY) return "expiring_soon";
  return "active";
}

/** Plain addresses open as links; wildcard (`*.`) addresses render as plain text. */
export function classifyCertAddress(address: string): CertAddressEntry {
  return {
    address,
    isWildcard: address.includes("*."),
  };
}

/** Format a Unix-seconds timestamp as a readable date. */
export function formatCertDate(untilUnixSec: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(untilUnixSec * 1000));
}

/** Monotonic guard so an older async check response never overwrites a newer one. */
export interface LatestGuard {
  next(): number;
  isLatest(token: number): boolean;
  invalidate(): void;
}

export function createLatestGuard(): LatestGuard {
  let current = 0;
  return {
    next() {
      current += 1;
      return current;
    },
    isLatest(token: number) {
      return token === current;
    },
    invalidate() {
      current += 1;
    },
  };
}
