import type { DonateStatus } from "./types.ts";

/**
 * Single URL for supporting SpoolBook. Never links to a payment provider directly
 * so the redirect destination can change on spoolbook.net without an app update.
 * Leave empty to hide the Donate button and pop-up completely.
 */
export const DONATE_URL = "https://spoolbook.net/donate";

/** Wait until the desktop app has been used on at least this many distinct days. */
export const MIN_USE_DAYS = 3;

/** Idle delay on Home before showing the pop-up (ms). */
export const DONATE_IDLE_MS = 10_000;

export function hasDonateUrl(url: string = DONATE_URL): boolean {
  return url.trim().length > 0;
}

export function isHomePage(page: string): boolean {
  return page === "home" || page === "my-printers";
}

export interface DonateUiContext {
  desktop: boolean;
  inHub: boolean;
  wallLink: boolean;
  bridgePrinter: string | null;
  isPhone: boolean;
  isFamiliar?: boolean;
  donateUrl?: string;
}

/**
 * True only for the desktop owner app when a non-empty donate URL is configured.
 * Always false on phone apps, Hub web clients, viewer/wall screens, slicer bridge,
 * or the Familiar.
 */
export function canShowDonateUi(ctx: DonateUiContext): boolean {
  if (!ctx.desktop) return false;
  if (ctx.inHub) return false;
  if (ctx.wallLink) return false;
  if (ctx.bridgePrinter) return false;
  if (ctx.isPhone) return false;
  if (ctx.isFamiliar) return false;
  return hasDonateUrl(ctx.donateUrl ?? DONATE_URL);
}

export interface DonatePromptContext extends DonateUiContext {
  status: DonateStatus | null;
  page: string;
  hasOpenDialog: boolean;
  isPrintStarting: boolean;
}

/**
 * True when the "Enjoying SpoolBook?" pop-up is eligible to appear after 10 s idle.
 * - Desktop owner only, non-empty URL.
 * - Never when `donated` is true (suppressed forever).
 * - Never until the app has been used on at least 3 different days.
 * - Once per version: shows when `app_version` differs from `last_prompt_version`.
 * - Only on Home, never over another dialog, never while a print is starting.
 */
export function shouldPromptDonate(ctx: DonatePromptContext): boolean {
  if (!canShowDonateUi(ctx)) return false;
  const st = ctx.status;
  if (!st || !st.desktop) return false;
  if (st.donated) return false;
  if (!isHomePage(ctx.page)) return false;
  if (ctx.hasOpenDialog || ctx.isPrintStarting) return false;
  if ((st.use_days?.length ?? 0) < MIN_USE_DAYS) return false;
  const version = st.app_version.trim();
  if (!version) return false;
  if (st.last_prompt_version === version) return false;
  return true;
}
