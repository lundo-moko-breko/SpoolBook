// Once a week, counts the prints of the last 7 days and leaves a message.

const WEEK = 7 * 24 * 60 * 60 * 1000;

function summary() {
  const since = new Date(Date.now() - WEEK).toISOString();
  const prints = spoolbook.read("prints", { since }).filter((p) => p.status !== "printing");
  const done = prints.filter((p) => p.status === "completed").length;
  const grams = Math.round(prints.reduce((sum, p) => sum + (p.used_g ?? 0), 0));
  if (!prints.length) return "Nothing printed in the last 7 days.";
  return `${prints.length} ${prints.length === 1 ? "print" : "prints"}, ${done} finished, ${grams} g of filament.`;
}

export function onTimer() {
  const last = spoolbook.memory.get();
  // The first week starts when it's installed.
  if (last === null) return spoolbook.memory.set(Date.now());
  if (Date.now() - last < WEEK) return;
  spoolbook.write("notices", { key: "week", title: "Your week of printing", text: summary() });
  spoolbook.memory.set(Date.now());
}

export const onStart = onTimer;

export function onAction() {
  return summary();
}
