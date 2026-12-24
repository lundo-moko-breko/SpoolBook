import type { DemoBackend } from "./types";

// Normal builds resolve `@demo-backend` to this stub so zero demo code or sample data enters `app/dist`.
export const demoBackend: DemoBackend | null = null;
