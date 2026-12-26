/**
 * SpoolBook for iPhone (ios/) shows this same web app and adds the phone's own
 * scanner and NFC reader as `window.spoolbookNative`. In a browser it's absent.
 */
export interface NativeReading {
  codes: { text: string; format: string }[];
  lines: string[];
}
export interface NativeTag {
  cancelled?: boolean;
  uid?: string;
  kind?: string;
  records?: { tnf: number; type: string; payload: string; uri?: string; text?: string }[];
  /** "NTAG213" | "NTAG215" | "NTAG216", from the chip's GET_VERSION answer. */
  model?: string;
  /** NDEF bytes the chip holds, as the phone reports it. */
  capacity?: number;
  writable?: boolean;
  /** NTAG / Ultralight pages 4–31, base64 (where the ACE format lives). */
  pages?: string;
  /** Number of 4-byte raw pages actually read (pages 4–31 is 28). */
  pagesRead?: number;
  /** Short error when reading raw pages failed or stopped part way. */
  pagesError?: string;
}
/** What to write: an NDEF message, or raw pages from `startPage` (base64). Only to the chip with `expectUid`. */
export interface NativeWriteJob {
  expectUid?: string;
  ndef?: string;
  pages?: string;
  startPage?: number;
}
export interface Native {
  version: number;
  platform: string;
  /** Opens the live scanner above the page; readings arrive as `spoolbook-scan` events. */
  startScanning(mode?: "codes" | "label"): Promise<boolean>;
  stopScanning(): Promise<boolean>;
  scanOnce(mode?: "label" | "qr"): Promise<NativeReading | null>;
  readTag(): Promise<NativeTag>;
  /** Newer iPhone app builds only. */
  writeTag?(job: NativeWriteJob): Promise<NativeTag>;
  haptic(kind?: "success" | "error" | "tap"): Promise<boolean>;
  forget(): Promise<boolean>;
  /** Newer phone app builds only: opens the native Hub addresses sheet. */
  openAddresses?(): Promise<boolean>;
  /** Newer phone app builds show a native connection button and panel over the page. */
  connectionButton?: boolean;
  /** Tells the native app where the spacer sits in the phone bar (CSS pixels), or null when hidden. */
  connectionButtonRoom?(room: { right: number; top: number; height: number } | null): void;
  /** Newer iPhone app builds only: a model site in a slide-up sheet that sends downloads to the Vault. */
  openSite?(url: string, name?: string): Promise<boolean>;
  /** Phone app builds: leaves the built-in offline demo and returns to the Hub/pairing screen. */
  leaveDemo?(): Promise<boolean> | void;
  /** Newer phone app builds: save an allow-listed offline Shopping copy for the active server. */
  shoppingOfflineSaveCopy?(json: string): Promise<boolean> | void;
  /** Newer phone app builds: read queued offline Shopping edits (JSON array of ShoppingOfflineChange). */
  shoppingOfflineReadQueue?(): Promise<string>;
  /** Newer phone app builds: confirm one offline Shopping entry was applied on the server so the phone may delete it. */
  shoppingOfflineConfirmEntry?(entryId: string): Promise<boolean>;
}
export interface NativeScanEvent extends NativeReading {
  /** "code": a code came into view. "label": the user asked for everything in view. */
  kind: "code" | "label";
}

export function native(): Native | null {
  if (typeof window === "undefined") return null;
  // In the demo the app offers only leaveDemo (see nativeLeaveDemo), so no scanner, chips or addresses.
  if (typeof __SPOOLBOOK_DEMO__ !== "undefined" && __SPOOLBOOK_DEMO__) return null;
  return (window as unknown as { spoolbookNative?: Native }).spoolbookNative ?? null;
}

/** Phone app builds in demo mode expose only `spoolbookNative.leaveDemo()`. */
export function nativeLeaveDemo(): (() => Promise<boolean> | void) | null {
  if (typeof window === "undefined") return null;
  const fn = (window as unknown as { spoolbookNative?: { leaveDemo?: () => Promise<boolean> | void } }).spoolbookNative?.leaveDemo;
  return typeof fn === "function" ? fn : null;
}

/** Apple Vision's symbology names ("VNBarcodeSymbologyEAN13") to the web scanner's ("ean_13"). */
export function visionFormat(format: string, text: string): { text: string; format: string } {
  const f = format.replace(/^VNBarcodeSymbology/, "").toLowerCase();
  const name = ({ ean13: "ean_13", ean8: "ean_8", upce: "upc_e", code128: "code_128", code39: "code_39", qr: "qr_code", datamatrix: "data_matrix", pdf417: "pdf417", aztec: "aztec", itf14: "itf" } as Record<string, string>)[f] ?? f;
  // Vision reads a UPC-A as a 13-digit EAN with a leading 0; show it the way the box prints it.
  return name === "ean_13" && /^0\d{12}$/.test(text) ? { text: text.slice(1), format: "upc_a" } : { text, format: name };
}
