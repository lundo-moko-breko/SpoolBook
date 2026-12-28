import type { PluginManifest, PluginOffer, PluginView, PluginWant } from "./plugins.pure";

// Made-up plug-ins for the browser preview.

const want = (key: string, kind: PluginWant["kind"], words: string, why: string, count = 0): PluginWant => ({ key, kind, words, why, allowed: true, count, last: count ? new Date(Date.now() - 12 * 60_000).toISOString() : null });

const webhook: PluginManifest = {
  id: "print-webhook", name: "Print webhook", version: "1.0.0", summary: "Tells another program on your network when a print ends.", author: { name: "Lundo" }, license: "MIT",
  actions: [{ id: "test", label: "Send a test" }],
  settings: [
    { key: "address", label: "Address", type: "url", required: true, placeholder: "http://192.168.1.20:8123/api/webhook/print", help: "Where to send the message." },
    { key: "token", label: "Token", type: "password", help: "Only if the other program asks for one." },
    { key: "when", label: "Send for", type: "choice", choices: [{ value: "all", label: "Every print" }, { value: "failed", label: "Failed prints only" }], default: "all" },
  ],
};
const weekly: PluginManifest = { id: "weekly-summary", name: "Weekly summary", version: "1.0.0", summary: "Puts a message on your Notifications page each week with what you printed.", author: { name: "Lundo" }, license: "MIT" };
const pack: PluginManifest = { id: "sample-pack", name: "Sample filament pack", version: "2.1.0", summary: "Filaments from a maker that isn't in the catalog yet, and Enchantments for them.", author: { name: "A SpoolBook user" }, license: "CC0-1.0" };

const webhookWants = [want("read:prints", "read", "See your print log, file names included", "To know when a print ends and what to send.", 14), want("net-setting:address", "connect", "Connect to 192.168.1.20:8123", "This is where the message goes.", 14)];
const offer = (manifest: PluginManifest, wants: PluginWant[], more: Partial<PluginOffer> = {}): PluginOffer => ({ manifest, icon: null, readme: `# ${manifest.name}\n\n${manifest.summary}\n\nTurn it on, fill in the settings, and it does the rest.`, source: "list", sha256: "0".repeat(64), wants, filaments: 0, enchantments: 0, installed: null, new_wants: [], withdrawn: null, ...more });

const offers = [offer(webhook, webhookWants), offer(weekly, [want("read:prints", "read", "See your print log, file names included", "To add up the week."), want("write:notices", "change", "Put messages on your Notifications page", "The summary goes there.")]), offer(pack, [], { filaments: 12, enchantments: 2 })];

const view = (o: PluginOffer, more: Partial<PluginView> = {}): PluginView => ({ ...o, on: true, state: o.filaments ? "ready" : "running", problem: null, values: {}, log: [], update: null, ...more });

const log = (min: number, text: string, problem = false) => ({ at: new Date(Date.now() - min * 60_000).toISOString(), text, problem });
let installed: PluginView[] = [
  view(offers[0], { values: { address: "http://192.168.1.20:8123/api/webhook/print", token: true, when: "all" }, log: [log(12, "Sent: Benchy.gcode completed"), log(190, "couldn't reach 192.168.1.20:8123: Connection refused", true), log(1500, "Installed version 1.0.0")], update: { ...offers[0], manifest: { ...webhook, version: "1.1.0" }, installed: "1.0.0", wants: [...webhookWants, want("read:spools", "read", "See your spools: color, weight left, dates and where they are", "To say how much filament is left.")], new_wants: ["read:spools"] } }),
  view(offers[2], { source: "file", on: false, state: "off" }),
];

export function sample(cmd: string, args: Record<string, unknown> = {}): unknown {
  const p = installed.find((x) => x.manifest.id === args.id);
  if (cmd === "browse") return { offers: offers.map((o) => ({ ...o, installed: installed.find((x) => x.manifest.id === o.manifest.id)?.manifest.version ?? null })), problem: null };
  if (cmd === "inspect") return { ...offers[1], source: "file" };
  if (cmd === "act") return "Sent. The other program answered OK.";
  if (cmd === "install") {
    const o = p?.update ?? offers.find((x) => x.manifest.id === args.id) ?? offers[1];
    const allow = args.allow as string[];
    const next = view({ ...o, source: args.path ? "file" : "list", wants: o.wants.map((w) => ({ ...w, allowed: allow.includes(w.key) })) }, { log: [log(0, `Installed version ${o.manifest.version}`)], values: p?.values ?? {} });
    installed = p ? installed.map((x) => (x === p ? next : x)) : [...installed, next];
  } else if (cmd === "remove") installed = installed.filter((x) => x !== p);
  else if (p) {
    const now = { ...p };
    if (cmd === "turn") Object.assign(now, { on: args.on, state: !args.on ? "off" : p.filaments ? "ready" : "running" });
    if (cmd === "allow") now.wants = p.wants.map((w) => (w.key === args.key ? { ...w, allowed: !!args.on } : w));
    if (cmd === "set") now.values = { ...p.values, ...(args.values as object) };
    installed = installed.map((x) => (x === p ? now : x));
  }
  return installed;
}
