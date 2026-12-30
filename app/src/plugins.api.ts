import { inTauri } from "./api";
import type { PluginOffer, PluginView } from "./plugins.pure";

// Plug-ins are managed in the window of the computer they run on, so these
// don't go through the Hub like the calls in api.ts.

type Install = { id: string; path?: string; sha256: string; allow: string[] };

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!inTauri) return (await import("./plugins.sample")).sample(cmd, args) as T;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>("plugins", { cmd, args: args ?? null });
}

export const pluginsApi = {
  list: () => call<PluginView[]>("list"),
  /** Gets the newest list of checked plug-ins. `problem` says why it's an older one. */
  browse: () => call<{ offers: PluginOffer[]; problem: string | null }>("browse"),
  inspect: (path: string) => call<PluginOffer>("inspect", { path }),
  install: (i: Install) => call<PluginView[]>("install", i),
  turn: (id: string, on: boolean) => call<PluginView[]>("turn", { id, on }),
  allow: (id: string, key: string, on: boolean) => call<PluginView[]>("allow", { id, key, on }),
  set: (id: string, values: Record<string, unknown>) => call<PluginView[]>("set", { id, values }),
  remove: (id: string, keep: boolean) => call<PluginView[]>("remove", { id, keep }),
  /** Presses one of its buttons; gives back what it says. */
  act: (id: string, action: string) => call<string>("act", { id, action }),

  /** A plug-in's file someone opened in Finder or Explorer, waiting to be asked about. */
  opened: (take: boolean) => (inTauri ? call<string | null>("opened", { on: take }) : Promise.resolve(null)),
  async onOpened(f: () => void): Promise<() => void> {
    if (!inTauri) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen("plugin-file", f);
  },

  async pickFile(): Promise<string | null> {
    if (!inTauri) return "~/Downloads/sample.sbplugin";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: false, multiple: false, title: "Choose a plug-in", filters: [{ name: "SpoolBook plug-in", extensions: ["sbplugin"] }] });
    return typeof picked === "string" ? picked : null;
  },
  /** Runs `f` when a plug-in starts, stops or runs into trouble. */
  async onChange(f: () => void): Promise<() => void> {
    if (!inTauri) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen("plugins-changed", f);
  },
};
