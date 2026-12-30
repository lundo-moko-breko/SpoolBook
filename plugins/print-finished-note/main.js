// Writes one line to the plug-in's log whenever a print ends.

function duration(start, end) {
  const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60000);
  if (!(minutes >= 0)) return null;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function describe(print) {
  // A print only has its printer's id: the name is in `printers`.
  const printer = spoolbook.read("printers").find((p) => p.id === print.printer);
  return [
    printer?.name || print.printer,
    print.file,
    duration(print.start, print.end),
    typeof print.used_g === "number" ? `${Math.round(print.used_g)} g` : null,
    print.status,
  ]
    .filter(Boolean) // what isn't known is left out
    .join(", ");
}

export function onEvent(name, print) {
  const line = describe(print);
  spoolbook.memory.set(line);
  spoolbook.log(line);
}

export function onAction() {
  return spoolbook.memory.get() || "No print has ended since this was turned on.";
}
