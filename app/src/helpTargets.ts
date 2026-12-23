import type { HelpTarget } from "./guides.pure.ts";

/**
 * Registry of every `openHelp(...)` target used from app UI screens.
 * Tested by `help.test.ts` so a renamed guide or heading fails the test suite.
 */
export const HELP_LINK_TARGETS = {
  gettingStarted: { label: "Getting started", slug: "getting-started" },
  phoneAndHub: { label: "Settings › Devices › Phone & Hub", slug: "phone-and-hub" },
} as const satisfies Record<string, HelpTarget>;
