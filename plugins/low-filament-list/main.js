// Once a week, lists active spools at or below the chosen weight in a notice.

const WEEK = 7 * 24 * 60 * 60 * 1000;

function threshold() {
  const value = Number(spoolbook.settings.threshold_g);
  return Number.isFinite(value) && value > 0 ? value : 200;
}

function formatList() {
  const limit = threshold();
  const spools = spoolbook.read("spools");
  const low = spools
    .filter((s) => !s.used_up && typeof s.remaining_g === "number" && s.remaining_g <= limit)
    .sort((a, b) => a.remaining_g - b.remaining_g);

  if (!low.length) {
    return {
      title: "Spools look good",
      text: `No spools are at or below ${Math.round(limit)} g.`,
      level: "info",
    };
  }

  const lines = low.map((s) => {
    const label = [s.filament, s.color].filter(Boolean).join(" ") || s.id;
    return `${label}: ${Math.round(s.remaining_g)} g left`;
  });
  return {
    title: `${low.length} ${low.length === 1 ? "spool is" : "spools are"} running low`,
    text: lines.join("\n"),
    level: "warning",
  };
}

export function onTimer() {
  const last = spoolbook.memory.get();
  // The first week starts when it's installed.
  if (last === null) return spoolbook.memory.set(Date.now());
  if (Date.now() - last < WEEK) return;

  const message = formatList();
  spoolbook.write("notices", {
    key: "low-spools",
    title: message.title,
    text: message.text,
    level: message.level,
  });
  spoolbook.log(`Checked spools: ${message.title}`);
  spoolbook.memory.set(Date.now());
}

export const onStart = onTimer;

export function onAction() {
  const message = formatList();
  return `${message.title}\n${message.text}`;
}
