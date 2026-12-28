import type { HelpTarget } from "./guides.pure.ts";

/**
 * Registry of every `openHelp(...)` target used from app UI screens.
 * Tested by `help.test.ts` so a renamed guide or heading fails the test suite.
 */
export const HELP_LINK_TARGETS = {
  gettingStarted: { label: "Getting started", slug: "getting-started" },
  connectPrinter: { label: "Printers › Live status", slug: "connect-a-printer" },
  printFromOrcaslicer: { label: "Printers › Send from your slicer", slug: "print-from-orcaslicer" },
  phoneNotifications: { label: "Hub Settings › Notifications", slug: "phone-notifications" },
  phoneAndHub: { label: "Hub Settings › Overview", slug: "phone-and-hub" },
  awayFromHomeTailscale: { label: "Hub Settings › Paired devices", slug: "away-from-home-tailscale" },
} as const satisfies Record<string, HelpTarget>;
