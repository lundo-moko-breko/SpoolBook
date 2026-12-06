import { useId } from "react";
import { colorHex, isMulticolor, multiHexes, patternOf } from "../colors";
import type { ColorPattern } from "../types";

/** A spool seen from the side: dark flange, wound filament in the color, hub in the middle. */
export default function Spool(props: {
  color: { name: string; hex?: string | null; hexes?: string[]; pattern?: ColorPattern };
  size?: number;
  /** Reagent traits such as silk, matte, translucent, glow. */
  traits?: string[];
  title?: string;
}) {
  const { color, size = 40, traits = [] } = props;
  const id = useId().replace(/:/g, "");
  const hex = colorHex(color);
  const own = multiHexes(color);
  // A split strand (dual, tri) shows as wedges, one color each, going round.
  const split = !!own && patternOf(color) === "split";
  const multi = !!own || ((isMulticolor(color.name) || traits.includes("multicolor")) && !hex);
  const silk = traits.includes("silk") || /silk|metal|shiny/i.test(color.name);
  const clear = traits.includes("translucent") || /clear|transparent|translucent/i.test(color.name);
  const fill = multi ? `url(#m${id})` : hex ?? "#9a9a9a";
  const rings = [39, 34, 29, 24, 19];

  return (
    <svg
      className="spool"
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label={props.title ?? color.name}
    >
      <title>{props.title ?? color.name}</title>
      <defs>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity={silk ? 0.55 : 0.18} />
          <stop offset="0.45" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity={silk ? 0.3 : 0.2} />
        </linearGradient>
        <linearGradient id={`m${id}`} x1="0" y1="0" x2="1" y2="1">
          {(own ?? ["#e8473c", "#f2a33a", "#f2d84a", "#4fbf6a", "#3b8fe0", "#8b5cd6"]).map((c, i, a) => (
            <stop key={c + i} offset={i / Math.max(1, a.length - 1)} stopColor={c} />
          ))}
        </linearGradient>
      </defs>
      {/* flange: a light rim so black filament still reads */}
      <circle cx="50" cy="50" r="48" fill="#5d6068" />
      <circle cx="50" cy="50" r="46.5" fill="#c9ccd2" />
      {/* wound filament */}
      {split ? (
        <g opacity={clear ? 0.72 : 1}>
          {Array.from({ length: own!.length * 3 }, (_, i) => {
            const n = own!.length * 3;
            const a0 = (i / n) * 2 * Math.PI - Math.PI / 2;
            const a1 = ((i + 1) / n) * 2 * Math.PI - Math.PI / 2;
            const d = `M50 50 L${50 + 44 * Math.cos(a0)} ${50 + 44 * Math.sin(a0)} A44 44 0 0 1 ${50 + 44 * Math.cos(a1)} ${50 + 44 * Math.sin(a1)} Z`;
            return <path key={i} d={d} fill={own![i % own!.length]} />;
          })}
        </g>
      ) : (
        <circle cx="50" cy="50" r="44" fill={fill} opacity={clear ? 0.72 : 1} />
      )}
      {rings.map((r) => (
        <circle key={r} cx="50" cy="50" r={r} fill="none" stroke="#000" strokeOpacity="0.1" strokeWidth="1" />
      ))}
      <circle cx="50" cy="50" r="44" fill={`url(#s${id})`} />
      {!hex && !multi && (
        <text x="50" y="34" textAnchor="middle" fontSize="18" fill="#fff" opacity="0.85">?</text>
      )}
      {/* hub */}
      <circle cx="50" cy="50" r="15" fill="#5d6068" />
      <circle cx="50" cy="50" r="13.5" fill="#d9dce0" />
      {[0, 120, 240].map((a) => (
        <circle
          key={a}
          cx={50 + 8 * Math.cos(((a - 90) * Math.PI) / 180)}
          cy={50 + 8 * Math.sin(((a - 90) * Math.PI) / 180)}
          r="2.6"
          fill="#5d6068"
        />
      ))}
      <circle cx="50" cy="50" r="3.5" fill="#3a3c42" />
    </svg>
  );
}
