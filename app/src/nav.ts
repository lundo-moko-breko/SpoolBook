import type { Page } from "./workshop";

export interface NavItem {
  id: Page;
  label: string;
  /** Shown instead of `label` when keeping just brands and colors. */
  colorsLabel?: string;
  icon: string;
  /** Hidden when keeping just brands and colors. */
  spoolsOnly?: boolean;
}
export interface NavSection {
  id: string;
  title: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    id: "workshop",
    title: "My workshop",
    items: [
      { id: "my-printers", label: "My printers", icon: "anvil" },
      { id: "vault", label: "Vault", icon: "vault" },
      { id: "presets", label: "Print setup", icon: "wand" },
      { id: "monitor", label: "Printer monitor", icon: "mirror" },
      { id: "prints", label: "Print log", icon: "hourglass" },
      { id: "my-filaments", label: "My filaments", icon: "flask" },
      { id: "places", label: "Locations", icon: "spire", spoolsOnly: true },
      { id: "labels", label: "Labels", icon: "sigil", spoolsOnly: true },
    ],
  },
  {
    id: "tools",
    title: "Tools",
    items: [
      { id: "bulk-add", label: "Bulk add spools", colorsLabel: "Bulk add colors", icon: "chest" },
      { id: "edit-spools", label: "Edit spools", icon: "quill", spoolsOnly: true },
      { id: "scan", label: "Scan station", icon: "orb" },
    ],
  },
  {
    id: "catalog",
    title: "Catalog",
    items: [
      { id: "filaments", label: "Filaments", icon: "tome" },
      { id: "printers", label: "Printers", icon: "codex" },
      { id: "lore", label: "Lore", icon: "scroll" },
      { id: "sites", label: "Model sites", icon: "portal" },
    ],
  },
];
