import { useEffect, useState } from "react";
import { type ThumbSizeConfig, readThumbSize, writeThumbSize } from "../partB.pure";

export function useThumbSize(cfg: ThumbSizeConfig): [number, (v: number) => void] {
  const [size, setSizeState] = useState<number>(() => readThumbSize(cfg));

  useEffect(() => {
    setSizeState(readThumbSize(cfg));
  }, [cfg.key]);

  const setSize = (v: number) => {
    const clamped = writeThumbSize(cfg, v);
    setSizeState(clamped);
  };

  return [size, setSize];
}

export function ThumbSizeSlider({
  config,
  value,
  onChange,
  label = "Thumbnail size",
  className = "",
}: {
  config: ThumbSizeConfig;
  value: number;
  onChange: (next: number) => void;
  label?: string;
  className?: string;
}) {
  return (
    <label className={`thumb-size-slider ${className}`.trim()} title={label}>
      <span className="thumb-size-icon thumb-size-icon-sm" aria-hidden="true">
        <svg viewBox="0 0 12 12" width="12" height="12">
          <rect x="2" y="2" width="3.5" height="3.5" rx="0.7" fill="currentColor" />
          <rect x="6.5" y="2" width="3.5" height="3.5" rx="0.7" fill="currentColor" />
          <rect x="2" y="6.5" width="3.5" height="3.5" rx="0.7" fill="currentColor" />
          <rect x="6.5" y="6.5" width="3.5" height="3.5" rx="0.7" fill="currentColor" />
        </svg>
      </span>
      <input
        type="range"
        min={config.min}
        max={config.max}
        step={config.step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="thumb-size-icon thumb-size-icon-lg" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="14" height="14">
          <rect x="1.5" y="1.5" width="11" height="11" rx="1.5" fill="currentColor" />
        </svg>
      </span>
    </label>
  );
}
