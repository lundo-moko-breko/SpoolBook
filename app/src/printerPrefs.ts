/**
 * Favorite and recently opened printers, kept on this device only (a phone
 * at the garage and a laptop at the desk can each have their own).
 */
const FAV = "spoolbook.printers.favorite";
const RECENT = "spoolbook.printers.recent";

function read(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function write(key: string, ids: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* private mode: it just isn't remembered */
  }
}

export const favoritePrinters = () => read(FAV);
export const isFavorite = (id: string) => read(FAV).includes(id);
export function toggleFavorite(id: string): boolean {
  const now = read(FAV);
  const on = !now.includes(id);
  write(FAV, on ? [...now, id] : now.filter((x) => x !== id));
  return on;
}

/** Remember a printer was just opened (newest first, a short list). */
export function touchPrinter(id: string) {
  write(RECENT, [id, ...read(RECENT).filter((x) => x !== id)].slice(0, 12));
}
export const recentPrinters = () => read(RECENT);

/** Printers for Home's squares: favorites, or the last opened if none are picked, then the rest. */
export function homePrinters(all: string[]): { ids: string[]; favorites: boolean } {
  const fav = favoritePrinters().filter((id) => all.includes(id));
  if (fav.length) return { ids: fav, favorites: true };
  const recent = recentPrinters().filter((id) => all.includes(id));
  return { ids: [...recent, ...all.filter((id) => !recent.includes(id))], favorites: false };
}
