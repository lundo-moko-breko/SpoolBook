// Once a week, leaves a message with the spools that are running low.

const WEEK = 7 * 24 * 60 * 60 * 1000;
const LONGEST = 280; // a message holds 500 characters, a button's answer 300

function low() {
  const limit = spoolbook.settings.threshold_g ?? 200;
  // remaining_g is left out when nobody knows it.
  const spools = spoolbook
    .read("spools")
    .filter((s) => !s.used_up && typeof s.remaining_g === "number" && s.remaining_g <= limit)
    .sort((a, b) => a.remaining_g - b.remaining_g);
  // A spool only has its filament's id: the names are in `filaments`.
  const names = new Map(spoolbook.read("filaments").map((f) => [f.id, [f.brand, f.name].filter(Boolean).join(" ")]));
  const lines = spools.map((s) => `${[names.get(s.filament) || s.filament, s.color].filter(Boolean).join(", ")}: ${Math.round(s.remaining_g)} g`);
  return { limit, count: lines.length, text: shorten(lines) };
}

// The emptiest spools come first, so those are the ones that stay.
function shorten(lines) {
  let text = "";
  for (let i = 0; i < lines.length; i++) {
    const next = text + (text && "\n") + lines[i];
    if (next.length > LONGEST - 20) return `${text}\nand ${lines.length - i} more`.trim();
    text = next;
  }
  return text;
}

export function onTimer() {
  const last = spoolbook.memory.get();
  // The first week starts when it's installed.
  if (last === null) return spoolbook.memory.set(Date.now());
  if (Date.now() - last < WEEK) return;
  const { count, text } = low();
  if (count) {
    const title = count === 1 ? "1 spool is running low" : `${count} spools are running low`;
    spoolbook.write("notices", { key: "low-spools", title, text, level: "warning" });
  }
  spoolbook.memory.set(Date.now());
}

export const onStart = onTimer;

export function onAction() {
  const { limit, count, text } = low();
  return count ? text : `No spool has ${limit} g or less left.`;
}
