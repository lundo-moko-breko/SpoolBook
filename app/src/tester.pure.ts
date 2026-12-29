// Trying a printer nobody has tried yet (spec §6i): which printers are tested,
// and what goes into a report. No DOM or API here, so `node --test` can run it.

import type { Live } from "./types.ts";

/** Printers somebody has used with SpoolBook, by the connection they used. Add one when a tester confirms it. */
export const TESTED: { maker: string; model: string; kind: "moonraker" | "bambu" | "anycubic" }[] = [
  { maker: "Bambu Lab", model: "A1", kind: "bambu" },
  { maker: "Anycubic", model: "Kobra S1 Max", kind: "anycubic" },
  { maker: "Anycubic", model: "Kobra S1 Max", kind: "moonraker" },
];

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Some catalogs put the maker in the model's name: don't say it twice. */
export function fullName(maker: string, model: string): string {
  return model.toLowerCase().startsWith(maker.toLowerCase()) ? model : `${maker} ${model}`.trim();
}

/** "Bambu Lab" + "Bambu Lab A1 mini" and "bambulab" + "A1 mini" are the same printer. */
export function printerKey(maker: string, model: string): string {
  const mk = plain(maker).replace(/lab$/, "");
  let m = plain(model);
  for (const start of [plain(maker), `${mk}lab`, mk]) {
    if (start && m.startsWith(start)) {
      m = m.slice(start.length);
      break;
    }
  }
  return `${mk}/${m}`;
}

/** Tested with this connection; with no connection chosen, with any. */
export function isTested(maker: string, model: string, kind?: string): boolean {
  const key = printerKey(maker, model);
  return TESTED.some((t) => (!kind || t.kind === kind) && printerKey(t.maker, t.model) === key);
}

/** The connections a report can name, in words. */
export const FAMILY_NAMES: Record<string, string> = {
  moonraker: "Klipper (Moonraker)",
  bambu: "Bambu Lab",
  anycubic: "Anycubic LAN Mode",
  creality: "Creality's own connection",
  elegoo: "Elegoo's own connection",
  flashforge: "Flashforge's own connection",
  octoprint: "OctoPrint",
  prusalink: "PrusaLink",
  duet: "Duet",
  snapmaker: "Snapmaker",
};

export interface CheckSection {
  id: string;
  title: string;
  ok: boolean;
  data: unknown;
}

/** What `tester_check` answers. Private details are already hidden in it. */
export interface CheckReport {
  format: number;
  app: string;
  os: string;
  maker: string;
  model: string;
  family: string;
  supported: boolean;
  live?: Partial<Live>;
  sections: CheckSection[];
}

/** One line on what the check found. */
export function verdict(r: CheckReport): string {
  const name = FAMILY_NAMES[r.family];
  if (r.supported && r.live?.online) return `SpoolBook can read this printer over ${name}. Compare what it read with the printer's screen.`;
  if (r.supported) return `It looks like ${name}, but SpoolBook couldn't read it. A report shows why.`;
  if (name) return `It answers over ${name}, which SpoolBook can't use yet. A report helps add it.`;
  return "SpoolBook doesn't know this printer's connection yet. A report helps find out how to add it.";
}

/** What SpoolBook read, for the person to check against the printer. */
export function readings(live: Partial<Live> | undefined): { id: string; label: string; value: string }[] {
  if (!live?.online) return [];
  // A Bambu A1 has no chamber sensor and says 5°.
  const temps = (live.temps ?? []).filter((t) => !(t.name === "chamber" && t.actual === 5 && !t.target)).map((t) => `${t.name} ${Math.round(t.actual)}°`).join(", ");
  const loaded = (live.slots ?? []).filter((s) => s.status === "loaded");
  const slots = live.slots?.length
    ? `${live.slots.length} slots${loaded.length ? `: ${loaded.map((s) => s.material ?? "loaded").join(", ")}` : ", none loaded"}`
    : "None";
  return [
    { id: "state", label: "What it's doing", value: `${live.state ?? "?"}${live.progress != null && live.state === "printing" ? `, ${Math.round(live.progress * 100)}%` : ""}` },
    { id: "temps", label: "Temperatures", value: temps || "None" },
    { id: "slots", label: "Filament slots", value: slots },
    { id: "camera", label: "Camera", value: live.camera ? "Found" : "Not found" },
  ];
}

export type Mark = "right" | "wrong";

/** Exactly what is shown, saved and sent: the parts left on, and the person's own answers. */
export function reportToSend(r: CheckReport, leftOut: ReadonlySet<string>, marks: Record<string, Mark>, note: string) {
  const { live, sections, ...head } = r;
  const told = { ...(Object.keys(marks).length ? { marks } : {}), ...(note.trim() ? { note: note.trim().slice(0, 2000) } : {}) };
  return {
    ...head,
    ...(live && !leftOut.has("live") ? { live } : {}),
    sections: sections.filter((s) => !leftOut.has(s.id)),
    ...(Object.keys(told).length ? { told } : {}),
  };
}

export interface SentReport {
  id: string;
  at: string;
  printer: string;
  status: string;
  message: string;
  version: string;
  changed: string;
}

export const STATUS_WORDS: Record<string, string> = {
  received: "Received",
  looking: "Being looked at",
  question: "There's a question for you",
  try_this: "Ready to try again",
  fixed: "Works now",
  closed: "Closed",
  gone: "No longer in the inbox",
};

/** A sent report has something new to tell: not just received, being looked at, or removed. */
export const hasNews = (s: SentReport) => ["question", "try_this", "fixed", "closed"].includes(s.status);

export function newsTitle(s: SentReport): string {
  if (s.status === "try_this") return `${s.printer}: there's a fix to try`;
  if (s.status === "fixed") return `${s.printer} works with SpoolBook now`;
  if (s.status === "question") return `${s.printer}: a question about your report`;
  return `${s.printer}: your report is closed`;
}
