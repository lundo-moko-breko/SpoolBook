// Self-authored SVG pictures for the SpoolBook demo sample library.
// Zero external images or URLs — everything is generated locally as data URLs.

function encodeSvg(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildPlateBackdrop(accent: string, label: string, bodySvg: string, badge?: string): string {
  const badgeSvg = badge
    ? `<g transform="translate(24 24)"><rect rx="8" width="118" height="28" fill="rgba(17,22,29,0.78)" stroke="rgba(255,255,255,0.16)"/><text x="59" y="19" text-anchor="middle" fill="#e5edf5" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="600">${badge}</text></g>`
    : "";
  return encodeSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" width="640" height="400">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1e242d"/>
          <stop offset="100%" stop-color="#12161c"/>
        </linearGradient>
        <linearGradient id="plate" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#2d3440"/>
          <stop offset="100%" stop-color="#1f252e"/>
        </linearGradient>
      </defs>
      <rect width="640" height="400" fill="url(#bg)"/>
      <polygon points="320,170 560,260 320,350 80,260" fill="url(#plate)" stroke="#475569" stroke-width="2"/>
      <g stroke="rgba(148,163,184,0.18)" stroke-width="1">
        <line x1="200" y1="215" x2="440" y2="305"/>
        <line x1="260" y1="192" x2="500" y2="282"/>
        <line x1="140" y1="238" x2="380" y2="328"/>
        <line x1="440" y1="215" x2="200" y2="305"/>
        <line x1="380" y1="192" x2="140" y2="282"/>
        <line x1="500" y1="238" x2="260" y2="328"/>
      </g>
      <ellipse cx="320" cy="268" rx="95" ry="34" fill="rgba(0,0,0,0.38)"/>
      ${bodySvg}
      ${badgeSvg}
      <g transform="translate(24 364)">
        <circle cx="8" cy="-4" r="6" fill="${accent}"/>
        <text x="22" y="0" fill="#cbd5e1" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="500">${label}</text>
      </g>
    </svg>`,
  );
}

export function demoModelPicture(modelId: string, color?: string, badge?: string): string {
  switch (modelId) {
    case "cable-clip": {
      const c = color ?? "#2E7D4F";
      return buildPlateBackdrop(
        c,
        "Desk Cable Clip · PLA",
        `<g transform="translate(320 245)">
          <path d="M-85,18 L-28,38 L-28,-38 C-28,-62 28,-62 28,-38 L28,38 L85,18 L85,42 L18,62 L18,-24 C18,-36 -18,-36 -18,-24 L-18,62 L-85,42 Z" fill="${c}" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
          <path d="M-85,18 L-28,38 L-18,34 L-18,-24 C-18,-36 18,-36 18,-24 L18,34 L28,38 L85,18 L70,6 L26,20 L26,-42 C26,-68 -26,-68 -26,-42 L-26,20 L-70,6 Z" fill="rgba(255,255,255,0.14)"/>
        </g>`,
        badge,
      );
    }
    case "herb-planter": {
      const c = color ?? "#6B9080";
      return buildPlateBackdrop(
        c,
        "Ribbed Herb Planter · PETG",
        `<g transform="translate(320 230)">
          <path d="M-64,-78 L64,-78 L50,48 C30,64 -30,64 -50,48 Z" fill="${c}" stroke="rgba(255,255,255,0.2)" stroke-width="2"/>
          <g stroke="rgba(0,0,0,0.22)" stroke-width="3">
            <line x1="-42" y1="-74" x2="-34" y2="52"/>
            <line x1="-20" y1="-72" x2="-16" y2="56"/>
            <line x1="0" y1="-72" x2="0" y2="58"/>
            <line x1="20" y1="-72" x2="16" y2="56"/>
            <line x1="42" y1="-74" x2="34" y2="52"/>
          </g>
          <ellipse cx="0" cy="-78" rx="64" ry="20" fill="${c}" stroke="rgba(255,255,255,0.3)" stroke-width="2"/>
          <ellipse cx="0" cy="-78" rx="50" ry="14" fill="#182026"/>
        </g>`,
        badge,
      );
    }
    case "desk-caddy": {
      const c = color ?? "#C95B3C";
      return buildPlateBackdrop(
        c,
        "Hex Desk Caddy · PLA",
        `<g transform="translate(320 232)">
          <polygon points="-86,-76 -34,-94 12,-76 12,48 -34,64 -86,48" fill="${c}" stroke="rgba(255,255,255,0.2)" stroke-width="2"/>
          <polygon points="-86,-76 -34,-94 12,-76 -34,-58" fill="rgba(255,255,255,0.16)"/>
          <polygon points="-72,-76 -34,-89 -2,-76 -34,-63" fill="#182026"/>
          <polygon points="8,-34 52,-48 92,-34 92,48 52,62 8,48" fill="${c}" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
          <polygon points="8,-34 52,-48 92,-34 52,-20" fill="rgba(255,255,255,0.16)"/>
          <polygon points="20,-34 52,-44 80,-34 52,-24" fill="#182026"/>
        </g>`,
        badge,
      );
    }
    default: {
      const c = color ?? "#2A62B6";
      return buildPlateBackdrop(
        c,
        "Bench Calibration Cube · PLA",
        `<g transform="translate(320 232)">
          <polygon points="0,-64 62,-32 62,36 0,68 -62,36 -62,-32" fill="${c}" stroke="rgba(255,255,255,0.24)" stroke-width="2"/>
          <polygon points="0,-64 62,-32 0,0 -62,-32" fill="rgba(255,255,255,0.18)"/>
          <polygon points="0,0 62,-32 62,36 0,68" fill="rgba(0,0,0,0.2)"/>
          <path d="M-18,-32 L18,-32 M0,-44 L0,-20" stroke="#182026" stroke-width="5" stroke-linecap="round"/>
        </g>`,
        badge,
      );
    }
  }
}

export function demoOfflineCameraPicture(printerName: string): string {
  return encodeSvg(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
      <rect width="640" height="360" fill="#151920"/>
      <circle cx="320" cy="156" r="28" fill="none" stroke="#64748b" stroke-width="3" stroke-dasharray="6 6"/>
      <text x="320" y="216" text-anchor="middle" fill="#cbd5e1" font-family="system-ui, -apple-system, sans-serif" font-size="20" font-weight="600">${printerName} is offline</text>
      <text x="320" y="242" text-anchor="middle" fill="#94a3b8" font-family="system-ui, -apple-system, sans-serif" font-size="14">Sample offline printer in the SpoolBook demo</text>
    </svg>`,
  );
}
