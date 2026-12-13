import type { Companion, SlicerConnection } from "./types";

/** "10.0.1.79:7125" or "http://printer.lan/" as plain lowercase host. */
const bareHost = (h?: string) =>
  (h ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");

/** Words for the connection type. */
const TYPES: Record<string, string> = { moonraker: "Moonraker", octoprint: "OctoPrint", prusalink: "PrusaLink", duet: "Duet", repetier: "Repetier", simplyprint: "SimplyPrint", flashair: "FlashAir", astrobox: "AstroBox", mks: "MKS", crealityprint: "Creality" };
export const connectionWords = (c: SlicerConnection) => `${TYPES[c.host_type.toLowerCase()] ?? (c.host_type || "network")} ${c.host}`;

/** The printer's known addresses (its network link, and where its live status is read). */
const addressesOf = (c: Companion) => [c.network?.ip, c.network?.host, c.scrying?.host].map(bareHost).filter(Boolean);

/**
 * Which connection to open with, without asking: the one you chose for this slicer if you ever
 * did ("" = the slicer's own), else the one whose address is this printer's, else the only one
 * there is. Only when several fit and none is this printer's does it need a choice (`ask`).
 */
export function pickConnection(c: Companion, slicer: string, rows: SlicerConnection[]): { name: string; auto: boolean; ask: boolean } {
  const chosen = c.slicers?.connection?.[slicer];
  if (chosen !== undefined) return { name: rows.some((r) => r.name === chosen) ? chosen : "", auto: false, ask: false };
  const mine = addressesOf(c);
  const hits = rows.filter((r) => mine.includes(bareHost(r.host)));
  if (hits.length === 1) return { name: hits[0].name, auto: true, ask: false };
  if (!hits.length && rows.length === 1) return { name: rows[0].name, auto: true, ask: false };
  return { name: "", auto: true, ask: rows.length > 1 };
}
