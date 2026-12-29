/** Settings that are on or off, though the slicer writes 1 or 0. */
const SWITCH = /^(enable|detect|only|precise|exclude|is)_/;

/** A slicer setting's value as people read it. */
export function settingText(key: string, value: string): string {
  if (SWITCH.test(key) && /^[01]$/.test(value)) return value === "1" ? "yes" : "no";
  if (value === "") return "empty";
  return value.length > 40 ? `${value.slice(0, 40)}…` : value;
}
