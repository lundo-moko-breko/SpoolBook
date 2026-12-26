/**
 * Pure allow-list policy for phone Model sites (`Sites.tsx`).
 *
 * Mirrors `ios/SpoolBook/ModelSitePolicy.swift` and
 * `android/app/src/main/java/app/spoolbook/phone/ModelSitePolicy.kt`.
 */
export const MODEL_SITE_DOMAIN_SUFFIXES = [
  "makerworld.com",
  "bambulab.com",
  "printables.com",
  "thingiverse.com",
  "thangs.com",
  "cults3d.com",
  "myminifactory.com",
] as const;

export const MODEL_SITE_EXACT_HOSTS = [
  "makerworld.bblmw.com",
  "public-cdn.bblmw.com",
  "account.prusa3d.com",
  "accounts.google.com",
  "appleid.apple.com",
] as const;

const FACEBOOK_PATHS = ["/login", "/login.php", "/dialog", "/checkpoint", "/privacy/consent", "/two_step_verification", "/recover", "/oidc", "/oauth", "/unified/login_via"];

/** Shared sign-in providers: only their sign-in pages, or the whole of Facebook and GitHub would open in the app. */
export const MODEL_SITE_SIGN_IN_PATHS: Record<string, string[]> = {
  "www.facebook.com": FACEBOOK_PATHS,
  "m.facebook.com": FACEBOOK_PATHS,
  "github.com": ["/login", "/session", "/sessions", "/password_reset"],
};

export const MODEL_SITE_LABELS = "MakerWorld, Printables, Thingiverse, Thangs, Cults3D, and MyMiniFactory";

function hasRawUserInfo(raw: string): boolean {
  const idx = raw.indexOf("://");
  if (idx < 0) return false;
  const rest = raw.slice(idx + 3);
  const end = rest.search(/[/?#]/);
  const authority = end < 0 ? rest : rest.slice(0, end);
  return authority.includes("@");
}

function isIpAddressLiteral(host: string): boolean {
  if (host.includes(":") || host.includes("[") || host.includes("]")) return true;
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

/** The address of a web page someone typed, or null for anything else ("javascript:", "file:", a bare word). */
export function webPageUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function isAllowedModelSiteUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (hasRawUserInfo(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  let host = parsed.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || isIpAddressLiteral(host)) return false;
  if ((MODEL_SITE_EXACT_HOSTS as readonly string[]).includes(host)) return true;
  const allowed = MODEL_SITE_SIGN_IN_PATHS[host];
  if (allowed) {
    // Facebook puts its version first: /v19.0/dialog/oauth
    const path = parsed.pathname.toLowerCase().replace(/^\/v[0-9.]+(?=\/)/, "");
    return allowed.some((p) => path === p || path.startsWith(`${p}/`));
  }
  return MODEL_SITE_DOMAIN_SUFFIXES.some((d) => host === d || host.endsWith(`.${d}`));
}
