// Empty stub used in normal builds (`mode !== "demo"`).
// Keeps all demo canvas/animation code out of `app/dist`.

import type { CSSProperties } from "react";
import type { Live } from "../types";

export interface DemoCameraCanvasProps {
  printerId: string;
  nickname: string;
  live: Live;
  className?: string;
  compact?: boolean;
  fullscreen?: boolean;
  style?: CSSProperties;
}

export default function DemoCameraCanvas(_props: DemoCameraCanvasProps) {
  return null;
}
