/** Filters, order and columns for My filaments: the same rules for its Filaments and Spools views. */

export type QuickFilter = "all" | "loaded" | "low" | "sealed" | "used";
export const QUICK_FILTERS: { id: QuickFilter; label: string; short: string }[] = [
  { id: "all", label: "All spools", short: "All" },
  { id: "loaded", label: "Loaded in a printer", short: "Loaded" },
  { id: "low", label: "Running low", short: "Low" },
  { id: "sealed", label: "Sealed", short: "Sealed" },
  { id: "used", label: "Used up", short: "Used up" },
];

/** One spool, or a color of a filament that is only counted (or listed with none). */
export interface FilterEntry {
  /** How many spools it stands for: 1 for a spool, the count for a counted color, 0 for a color you have none of. */
  n: number;
  /** Name, color, store, lot, code and place, in lower case. */
  text: string;
  family: string;
  colorGroups: string[];
  /** `place:<id>`, `printer:<id>` or `shelf`. Empty for a color you have none of. */
  where: string;
  loaded?: boolean;
  low?: boolean;
  opened?: boolean;
  emptied?: boolean;
}

export interface SpoolFilter {
  quick: QuickFilter;
  family: string | null;
  where: string | null;
  color: string | null;
  query: string;
}
export const NO_FILTER: SpoolFilter = { quick: "all", family: null, where: null, color: null, query: "" };

export function matchesFilter(e: FilterEntry, f: SpoolFilter): boolean {
  if (f.quick === "used" ? !e.emptied : e.emptied) return false;
  if (f.quick !== "all" && !e.n) return false;
  if (f.quick === "loaded" && !e.loaded) return false;
  if (f.quick === "low" && !e.low) return false;
  if (f.quick === "sealed" && e.opened) return false;
  if (f.family && e.family !== f.family) return false;
  if (f.where && e.where !== f.where) return false;
  if (f.color && !e.colorGroups.includes(f.color)) return false;
  return f.query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => e.text.includes(w));
}

/** How many spools a filter would show. */
export const countSpools = (list: FilterEntry[], f: SpoolFilter) => list.reduce((n, e) => n + (matchesFilter(e, f) ? e.n : 0), 0);

/** Filters switched on, besides the search. */
export const activeFilters = (f: SpoolFilter) => [f.quick !== "all", f.family, f.where, f.color].filter(Boolean).length;

export const isLow = (left: number | undefined, full: number | undefined, lowPct: number) =>
  left !== undefined && (left / (full || 1000)) * 100 <= lowPct;

export type SpoolColumn = "where" | "left" | "opened" | "price" | "store" | "purchased" | "lot";
export type SpoolSort = "name" | SpoolColumn;

/** The columns that fit a list this wide (px), most useful first. Under 560 px each spool is one line without columns. */
export function columnsFor(width: number): SpoolColumn[] {
  const at: [SpoolColumn, number][] = [["where", 560], ["left", 560], ["opened", 680], ["price", 780], ["store", 880], ["purchased", 980], ["lot", 1100]];
  return at.filter(([, w]) => width >= w).map(([c]) => c);
}

export interface SortKeys {
  name: string;
  where: string;
  left?: number;
  opened?: string;
  price?: number;
  store?: string;
  purchased?: string;
  lot?: string;
}

/** Orders by a column, blanks last either way, then by name. */
export function bySpoolColumn(sort: SpoolSort, down: boolean) {
  return (a: SortKeys, b: SortKeys): number => {
    const x = a[sort];
    const y = b[sort];
    const none = (v: unknown) => v === undefined || v === "";
    const byName = a.name.localeCompare(b.name, undefined, { numeric: true });
    if (none(x) || none(y)) return none(x) && none(y) ? byName : none(x) ? 1 : -1;
    const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return (down ? -d : d) || byName;
  };
}

/** Ticks or unticks `id`; with `from` (Shift held), everything between the two in the list as well. */
export function togglePick(picked: ReadonlySet<string>, list: string[], id: string, from?: string | null): Set<string> {
  const next = new Set(picked);
  const on = !picked.has(id);
  const a = from ? list.indexOf(from) : -1;
  const b = list.indexOf(id);
  const ids = a >= 0 && b >= 0 ? list.slice(Math.min(a, b), Math.max(a, b) + 1) : [id];
  for (const x of ids) on ? next.add(x) : next.delete(x);
  return next;
}

/** Where a link to My filaments leads: `spools`, `spools:<spool id>`, or a filament (`<stash id>#<spool id>`). */
export function parseMyFilamentsFocus(f?: string): { view?: "filaments" | "spools"; filament?: string; spool?: string } {
  if (!f) return {};
  if (f === "spools") return { view: "spools" };
  if (f.startsWith("spools:")) return { view: "spools", spool: f.slice(7) || undefined };
  const i = f.indexOf("#");
  return i === -1 ? { view: "filaments", filament: f } : { view: "filaments", filament: f.slice(0, i) || undefined, spool: f.slice(i + 1) || undefined };
}
