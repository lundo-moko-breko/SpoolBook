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
      { id: "my-filaments", label: "My filaments", icon: "flask" },
      { id: "monitor", label: "Printer monitor", icon: "mirror" },
      { id: "vault", label: "Vault", icon: "vault" },
      { id: "media", label: "Media", icon: "media" },
      { id: "sites", label: "Model sites", icon: "portal" },
      { id: "presets", label: "Print setup", icon: "wand" },
      { id: "lore", label: "Lore", icon: "scroll" },
      { id: "places", label: "Locations", icon: "spire", spoolsOnly: true },
    ],
  },
  {
    id: "tools",
    title: "Tools",
    items: [
      { id: "labels", label: "Labels", icon: "sigil", spoolsOnly: true },
      { id: "bulk-add", label: "Bulk add spools", colorsLabel: "Bulk add colors", icon: "chest" },
      { id: "edit-spools", label: "Edit spools", icon: "quill", spoolsOnly: true },
      { id: "scan", label: "Scan station", icon: "orb" },
      { id: "shopping", label: "Shopping", icon: "chest" },
      { id: "trash", label: "Trash", icon: "trash" },
    ],
  },
];
