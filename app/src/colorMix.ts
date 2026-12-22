// color-mix() for older web views. macOS's own web view decides what CSS works
// in the desktop app, and before Safari 16.2 (macOS Monterey, for one) it drops
// every rule that uses color-mix(). Newer ones never run any of this.

const supported = typeof CSS === "undefined" || CSS.supports("color", "color-mix(in srgb, red 50%, blue)");

type Rgba = [r: number, g: number, b: number, a: number];

// The one shape styles.css uses: color-mix(in srgb, <color> <n>%, <color>).
const COLOR = String.raw`(?:var\([^()]*\)|[^(),\s]+)`;
const MIX = new RegExp(String.raw`color-mix\(in srgb,\s*(${COLOR})\s+([\d.]+)%,\s*(${COLOR})\)`, "g");

/** A color as this page shows it, theme variables included. Null when it isn't one here. */
function resolve(color: string, probe: HTMLElement): Rgba | null {
  if (color === "transparent") return [0, 0, 0, 0];
  // A variable that only some element sets resolves to nothing on the probe.
  const name = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
  if (name && !getComputedStyle(probe).getPropertyValue(name).trim()) return null;
  probe.style.color = "";
  probe.style.color = color;
  if (!probe.style.color) return null;
  const n = getComputedStyle(probe).color.match(/[\d.]+/g)?.map(Number);
  return n && n.length >= 3 ? [n[0], n[1], n[2], n[3] ?? 1] : null;
}

/** The same sum the browser does: weighted by share and by how solid each color is. */
function mix(a: Rgba, share: number, b: Rgba): string {
  const wa = a[3] * share;
  const wb = b[3] * (1 - share);
  const alpha = wa + wb;
  const ch = (i: 0 | 1 | 2) => (alpha ? Math.round((a[i] * wa + b[i] * wb) / alpha) : 0);
  return `rgba(${ch(0)}, ${ch(1)}, ${ch(2)}, ${Math.round(alpha * 1000) / 1000})`;
}

function replaceMixes(css: string): string {
  const probe = document.createElement("span");
  probe.hidden = true;
  document.documentElement.append(probe);
  const out = css.replace(MIX, (_, a: string, pct: string, b: string) => {
    const ca = resolve(a, probe);
    const cb = resolve(b, probe);
    return ca && cb ? mix(ca, Number(pct) / 100, cb) : a;
  });
  probe.remove();
  return out;
}

/** A color for an inline style: color-mix() as it is, or worked out where it isn't known. */
export const mixedColor = (css: string) => (supported ? css : replaceMixes(css));

/** Puts the mixed colors back on older web views, and again when the theme changes. */
export async function fillInColorMix() {
  if (supported) return;
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  const sheets = await Promise.all(
    links.map(async (link) => {
      const css = await (await fetch(link.href)).text();
      const style = document.createElement("style");
      link.after(style);
      return { css, style };
    }),
  );
  const fill = () => {
    for (const s of sheets) s.style.textContent = replaceMixes(s.css);
  };
  fill();
  new MutationObserver(fill).observe(document.documentElement, { attributeFilter: ["data-theme", "data-scheme"] });
}
