// Logs a single summary line whenever a print ends.

function formatDuration(start, end) {
  if (!start || !end) return "time unknown";
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return "time unknown";
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatPrint(print) {
  const printer = print.printer || "unknown printer";
  const model = print.file || "unknown file";
  const time = formatDuration(print.start, print.end);
  const grams = typeof print.used_g === "number" ? `${print.used_g.toFixed(1)} g` : "grams unknown";
  const status = print.status ? ` (${print.status})` : "";
  return `${printer} — ${model} — ${time} — ${grams}${status}`;
}

export function onEvent(name, print) {
  if (name !== "print.ended" || !print) return;
  const line = formatPrint(print);
  spoolbook.memory.set(line);
  spoolbook.log(line);
}

export function onAction() {
  return spoolbook.memory.get() || "No finished print logged yet.";
}
