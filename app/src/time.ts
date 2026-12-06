/**
 * Time: moments are stored in UTC (ISO, "2026-12-03T05:36:51Z"); each device
 * shows them in its own time zone, the device's by default or the one picked
 * in Settings. Plain days ("2026-12-02") are the day where you were.
 */
const KEY = "spoolbook.timeZone";

export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The zone this device shows times in. */
export function timeZone(): string {
  try {
    const z = localStorage.getItem(KEY);
    if (z && validZone(z)) return z;
  } catch {
    /* no storage: the device's zone */
  }
  return deviceZone();
}

/** Picks a zone for this device; empty = follow the device. */
export function setTimeZone(z: string) {
  try {
    if (z) localStorage.setItem(KEY, z);
    else localStorage.removeItem(KEY);
  } catch {
    /* not remembered */
  }
}

export function validZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

/** Every zone the browser knows, for the picker. */
export function allZones(): string[] {
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  return f ? f("timeZone") : [deviceZone(), "UTC"];
}

/** Now, in UTC. */
export const now = () => new Date().toISOString();

/** The day a moment falls on in your zone, as YYYY-MM-DD. */
export function dayOf(at: Date | string = new Date()): string {
  const d = typeof at === "string" ? new Date(at) : at;
  return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Whole days from a moment or a day until today. */
export function daysSince(at: string): number {
  const a = isDay(at) ? at : dayOf(at);
  return Math.round((Date.parse(dayOf() + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/** "Today 9:40 PM", "Yesterday 8:02 AM", "Nov 28, 3:15 PM"; a plain day stays a day. */
export function showWhen(at?: string): string {
  if (!at) return "";
  if (isDay(at)) return at;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const tz = timeZone();
  const time = new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  const ago = daysSince(at);
  if (ago === 0) return `Today ${time}`;
  if (ago === 1) return `Yesterday ${time}`;
  const sameYear = dayOf(d).slice(0, 4) === dayOf().slice(0, 4);
  const day = new Intl.DateTimeFormat(undefined, { timeZone: tz, month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
  return `${day}, ${time}`;
}
