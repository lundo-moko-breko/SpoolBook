// Sends a small JSON message to the address in the settings when a print ends.

const { address, token, when } = spoolbook.settings;

function send(message) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const answer = spoolbook.fetch(address, { method: "POST", headers, body: JSON.stringify(message) });
  if (answer.status < 200 || answer.status > 299) throw new Error(`The other program answered with an error (${answer.status}).`);
}

export function onEvent(name, print) {
  if (when === "failed" && print.status === "completed") return;
  send({ event: name, print });
  spoolbook.log(`Sent: ${print.file ?? "a print"} (${print.status})`);
}

export function onAction() {
  send({ event: "test", print: { file: "test.gcode", status: "completed" } });
  return "Sent. The other program answered OK.";
}
