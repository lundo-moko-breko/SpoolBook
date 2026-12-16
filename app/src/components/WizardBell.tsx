import type { Notice } from "../types";

/**
 * The notifications button: a wizard's bust holding a staff. The orb on the
 * staff glows and pulses while something is waiting, in the color of the most
 * urgent notice (purple: news, amber: a warning, red: critical).
 */
export default function WizardBell(props: { open: Notice[]; active: boolean; onClick: () => void; size?: number }) {
  const n = props.open.length;
  const level = props.open.some((x) => x.level === "critical") ? "critical" : props.open.some((x) => x.level === "warning") ? "warning" : "info";
  const s = props.size ?? 34;
  const label = n ? `Notifications, ${n} waiting` : "Notifications, nothing waiting";
  return (
    <button className={`wizard-bell ${n ? `lit ${level}` : ""} ${props.active ? "on" : ""}`} onClick={props.onClick} aria-label={label} title={label}>
      <svg width={Math.round((s * 36) / 32)} height={s} viewBox="0 0 36 32" aria-hidden="true">
        {/* The glow behind the orb. */}
        <circle className="wb-halo" cx="28.4" cy="5.8" r="6" />
        <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          {/* Pointed hat with a bent tip, and its brim. */}
          <path d="M7.2 12.2C9 8.6 10.8 4.6 13.4 1.8c.6 1.4 1.8 1.9 3 2-1.4 1.6-.6 4.8 2.4 8.4" />
          <path d="M3.4 12.4c5.4 1.5 14 1.5 19.6 0" />
          {/* Face, eyes and moustache. */}
          <path d="M7.9 13.4c0 1.4.5 2.4 1.3 3M17.9 13.4c0 1.4-.5 2.4-1.3 3" />
          <path d="M10.6 14.7h1.3M14.2 14.7h1.3" />
          <path d="M10.6 16.9c1 .6 1.7.6 2.3-.1.6.7 1.3.7 2.3.1" />
          {/* A long pointed beard. */}
          <path d="M8.8 16.4c.4 3.6 2.1 6.8 4.1 8.8 2-2 3.7-5.2 4.1-8.8" />
          {/* Shoulders of the robe, and the arm up to the staff. */}
          <path d="M2 31c.3-4.4 2.8-6.9 6.9-8M19.6 31c-.2-1.8-.7-3.4-1.6-4.6" />
          <path d="M17.2 23.2c2.8-.3 5.6-1 8.6-2.4" />
          {/* The hand round the staff. */}
          <path d="M26.2 19.4h4.4v3.4h-4.4z" />
          {/* The staff, and the claws holding the orb. */}
          <path d="M28.4 11.2V31.2" />
          <path d="M25.2 7.8c.4 2.2 1.5 3.3 3.2 3.5 1.7-.2 2.8-1.3 3.2-3.5" />
        </g>
        <circle className="wb-orb" cx="28.4" cy="5.8" r="3.3" />
      </svg>
      {n > 0 && <span className="wb-count">{n > 99 ? "99+" : n}</span>}
    </button>
  );
}
