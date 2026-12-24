// Small line icons with a spellbook flavor, drawn to read clearly at 18 px.
const PATHS: Record<string, string> = {
  // My printers: an anvil, where things get made.
  anvil: "M3.5 7.5h12c0 2.6 2 4.3 5 4.3v1.2c-3 0-4.3 1-4.3 3H7.8c0-2-1.2-3-3.3-3zM8 16v2.5h8V16M5.5 20.5h13",
  // My filaments: a potion flask.
  flask: "M9.5 3h5M10.5 3v5.6l-4.4 7.1a3.6 3.6 0 0 0 3.1 5.3h5.6a3.6 3.6 0 0 0 3.1-5.3l-4.4-7.1V3M7.7 14.5h8.6",
  // Bulk add: a treasure chest.
  chest: "M3.5 10.5A4.5 4.5 0 0 1 8 6h8a4.5 4.5 0 0 1 4.5 4.5V20h-17zM3.5 12.5h17M10.8 11.2h2.4v3.2h-2.4z",
  // Edit spools: a quill.
  quill: "M20 3.5c-6.5.8-11 5.2-12.8 11.6L6 20.5M20 3.5c-.9 5.4-4.4 9.4-9.7 11.3M8.8 13.2l4.2.9",
  // Scan station: a crystal ball.
  // Printer monitor: a scrying mirror.
  mirror: "M12 2.8a5.6 6.6 0 1 1 0 13.2 5.6 6.6 0 0 1 0-13.2zM12 16v4.6M8.8 20.6h6.4M9.4 7.4a3.2 3.2 0 0 1 2.6-1.8",
  orb: "M12 3.5a6.3 6.3 0 1 1 0 12.6 6.3 6.3 0 0 1 0-12.6zM7.2 20.5h9.6l-1.8-3H9zM9.4 8.6a2.8 2.8 0 0 1 2.6-2",
  // Filament catalog: an open tome.
  tome: "M3 6.2c3-1.1 6-.9 9 1 3-1.9 6-2.1 9-1v12.3c-3-1.1-6-.9-9 1-3-1.9-6-2.1-9-1zM12 7.2v12.3",
  // Printer catalog: a bestiary of machines (a closed codex with a cog).
  // Print log: an hourglass.
  hourglass: "M6.5 3.5h11M6.5 20.5h11M8 3.5c0 4.2 4 5.6 4 8.5s-4 4.3-4 8.5M16 3.5c0 4.2-4 5.6-4 8.5s4 4.3 4 8.5M10 18.5h4",
  scroll: "M7 4.5h11.5a2 2 0 0 1 0 4H17v10a2 2 0 0 1-2 2H5.5a2 2 0 0 1 0-4H7zM7 16.5V6.5a2 2 0 0 0-2-2M5.5 16.5H15M10 9.5h4.5M10 12.5h4.5",
  codex: "M5.5 4h11a2 2 0 0 1 2 2v14h-11a2 2 0 0 1-2-2zM5.5 18a2 2 0 0 1 2-2h11M12 7.3v1M12 12.7v1M9.3 10.5h1M13.7 10.5h1M12 9.1a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z",
  // Settings: a rune circle.
  rune: "M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM12 1.8v3M12 19.2v3M1.8 12h3M19.2 12h3M12 8.5l3 3.5-3 3.5-3-3.5z",
  // The library tower (was Library and sync).
  tower: "M6 21V9.5L12 4l6 5.5V21zM10 21v-3.8a2 2 0 0 1 4 0V21M10.2 11.5h3.6M4.5 21h15",
  // Presets: a wand with sparks, for Pull and Cast.
  wand: "M4 20 15.5 8.5M13.5 6.5l4 4M18 2.8v2.4M16.8 4h2.4M20.5 7.8v1.8M19.6 8.7h1.8M9.2 3.5v1.8M8.3 4.4h1.8",
  // Labels: a sigil tag on a string.
  sigil: "M4 12.5V5.2c0-.7.5-1.2 1.2-1.2h7.3l8 8-8.5 8.5zM8.3 8.3a.9.9 0 1 0 .01 0M13 10.5l-2.5 4.5h3.5l-2.5 4",
  // Locations: a wizard's tower, pointed roof with a star.
  spire: "M7 9.5 12 2.8l5 6.7zM6.5 9.5h11M8.2 9.5V21M15.8 9.5V21M10.5 21v-2.6a1.5 1.5 0 0 1 3 0V21M12 12.3v2.2M5 21h14M19 3v2.4M17.8 4.2h2.4",
  // Places: a keep with rooms (towers over a wall).
  keep: "M3.5 21V10h3V7.5h2V10h7V7.5h2V10h3v11zM10 21v-4a2 2 0 0 1 4 0v4M3.5 13.5h17M6.5 7.5V4.5M17.5 7.5V4.5",
  // Model sites: a portal, an arched gate with a swirl.
  portal: "M5 21V10a7 7 0 0 1 14 0v11M3.5 21h17M12 9.2a2.6 2.6 0 1 1-2.6 2.6c0-2.4 2-4.3 4.6-4.3a4.6 4.6 0 0 1 4.6 4.6",
  // The Vault: a round vault door with its wheel.
  vault: "M4 4.5h16v14.5H4zM12 7.6a4.15 4.15 0 1 1 0 8.3 4.15 4.15 0 0 1 0-8.3zM12 9.9v3.7M10.15 11.75h3.7M6.5 19v1.6M17.5 19v1.6M17.5 9.5v4.5",
  // Media gallery: a framed picture with mountains and a sun.
  media: "M3.5 5.5h17v13h-17zM8.5 10a1.3 1.3 0 1 1 0 .01M3.5 16l4.8-4.2 3.7 3.4 2.8-2.4 5.7 5.2",
  // Save picture: a camera.
  camera: "M4 8.5h3.2l1.6-2.5h6.4l1.6 2.5H20a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5V10A1.5 1.5 0 0 1 4 8.5zM12 17a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z",
  // Trash: a wastebasket with a lid.
  trash: "M4.5 6.5h15M9.5 6.5V4.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2M6.5 6.5l1 13a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-13M10 10.5v6M14 10.5v6",
};

export default function Icon(props: { name: keyof typeof PATHS | string; size?: number }) {
  const d = PATHS[props.name];
  if (!d) return null;
  const s = props.size ?? 18;
  return (
    <svg className="icon" width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
