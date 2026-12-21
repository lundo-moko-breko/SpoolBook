import type { Notice } from "../types";

/**
 * The notifications button: Lundo's wizard with a staff (public/wizard-bell.png).
 * The orb and its rays are see-through, so a colored disc behind the picture
 * shows through them: quiet grey-blue when nothing waits, and cycling, pulsing
 * colors when something does (purple news, amber warning, red critical).
 */
export default function WizardBell(props: { open: Notice[]; active: boolean; onClick: () => void; size?: number }) {
  const n = props.open.length;
  const level = props.open.some((x) => x.level === "critical") ? "critical" : props.open.some((x) => x.level === "warning") ? "warning" : "info";
  const s = props.size ?? 56;
  const label = n ? `Lore: ${n} notification${n === 1 ? "" : "s"} waiting (⌘L)` : "Lore: nothing waiting (⌘L)";
  return (
    <button className={`wizard-bell ${n ? `lit ${level}` : ""} ${props.active ? "on" : ""}`} onClick={props.onClick} aria-label={label} title={label}>
      <span className="wb-art" style={{ width: s, height: s }}>
        <span className="wb-light" aria-hidden="true" />
        {["", "-fire", "-water", "-necro", "-cleric"].map((v) => (
          <img key={v} className={`wb-img wb-${v.slice(1) || "base"}`} src={`/wizard-bell${v}.png`} alt="" width={s} height={s} draggable={false} />
        ))}
      </span>
      {n > 0 && <span className="wb-count">{n > 99 ? "99+" : n}</span>}
    </button>
  );
}
