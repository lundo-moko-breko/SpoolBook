/**
 * Pure types and helpers for Hub Advanced services (port settings).
 * Matches the Rust `hub_ports` / `hub_ports_check` / `hub_ports_set` contract.
 */

export interface PortUse {
  chosen?: number | null;
  automatic: number[];
  using?: number | null;
  off: boolean;
}

export interface HubPorts {
  hub: PortUse;
  bridge: PortUse;
  old: number[];
  old_answering: number[];
}

export interface PortCheckResult {
  free: boolean;
  trouble?: "in_use" | "not_allowed" | "other" | null;
  message?: string | null;
  /** A free port close by, when this one can't be used. */
  suggest?: number | null;
}

export interface HubPortsChange {
  hub?: number | "auto";
  bridge?: number | "auto" | "off";
  forget_old?: boolean;
}

/** True when automatic port selection moved away from the first preferred port. */
export function didAutoPortMove(use: PortUse): boolean {
  if (use.off || use.chosen != null) return false;
  if (use.using == null || !use.automatic.length) return false;
  return use.using !== use.automatic[0];
}

/** Quiet one-line notice when automatic selection moved either service to a fallback port. */
export function movedPortNotice(ports: HubPorts): string | null {
  const parts: string[] = [];
  if (didAutoPortMove(ports.hub)) {
    parts.push(`Hub is using port ${ports.hub.using} instead of ${ports.hub.automatic[0]}`);
  }
  if (didAutoPortMove(ports.bridge)) {
    parts.push(`Slicer bridge is using port ${ports.bridge.using} instead of ${ports.bridge.automatic[0]}`);
  }
  if (!parts.length) return null;
  return `${parts.join(". ")}. Update bookmarks or slicer addresses if needed.`;
}

/** Human-readable description of a port configuration. */
export function formatPortLabel(use: PortUse): string {
  if (use.off) return "Off";
  if (use.chosen != null) return `Port ${use.chosen} (chosen)`;
  if (use.using != null) return `Port ${use.using} (automatic)`;
  if (use.automatic.length) return `Automatic (tries ${use.automatic.join(", ")})`;
  return "Automatic";
}

export type PortValidation =
  | { ok: true; value: number | "auto" | "off" }
  | { ok: false; message: string };

/**
 * Validates a user-entered port string for Hub or Slicer bridge.
 * Accepts "auto", optionally "off" (bridge only), or an integer 1..65535.
 */
export function validatePortInput(
  raw: string,
  opts?: { allowOff?: boolean; otherPort?: number | null },
): PortValidation {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned === "auto" || cleaned === "automatic") {
    return { ok: true, value: "auto" };
  }
  if (cleaned === "off" || cleaned === "0") {
    if (opts?.allowOff) return { ok: true, value: "off" };
    return { ok: false, message: "The Hub port cannot be turned off or set to 0." };
  }
  if (!/^\d+$/.test(cleaned)) {
    return { ok: false, message: "Enter a port number between 1 and 65535." };
  }
  const num = Number(cleaned);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    return { ok: false, message: "Enter a port number between 1 and 65535." };
  }
  if (opts?.otherPort != null && num === opts.otherPort) {
    return { ok: false, message: `Port ${num} is already used by the other service.` };
  }
  return { ok: true, value: num };
}

/** Short friendly message for a port check response. */
export function describePortCheck(port: number, res: PortCheckResult): string {
  if (res.free) return `Port ${port} is free.`;
  if (res.message?.trim()) return res.message.trim();
  if (res.trouble === "in_use") return `Port ${port} is already in use.`;
  if (res.trouble === "not_allowed") return `Port ${port} is not allowed on this computer.`;
  return `Port ${port} is not available.`;
}
