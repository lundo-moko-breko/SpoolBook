import { useId, useMemo } from "react";
import { useWorkshop } from "../workshop";

/**
 * "Bought from": type a store, or pick one you've entered before
 * (most used first). Matching ignores case, so "micro center" and
 * "Micro Center" are one store.
 */
export function StoreInput(props: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const ws = useWorkshop();
  const id = useId();
  const stores = useMemo(() => {
    const count = new Map<string, { name: string; n: number }>();
    for (const s of ws.spools) {
      const name = (s.record.store ?? "").trim();
      if (!name) continue;
      const k = name.toLowerCase();
      const x = count.get(k);
      if (x) x.n++;
      else count.set(k, { name, n: 1 });
    }
    return [...count.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((x) => x.name);
  }, [ws.spools]);
  // Typing a known store in another case snaps to how it was written before.
  const settle = (v: string) => stores.find((s) => s.toLowerCase() === v.trim().toLowerCase()) ?? v;
  return (
    <>
      <input list={id} value={props.value} onChange={(e) => props.onChange(e.target.value)} onBlur={(e) => props.value && props.onChange(settle(e.target.value))} placeholder={props.placeholder} autoComplete="off" />
      <datalist id={id}>
        {stores.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </>
  );
}
