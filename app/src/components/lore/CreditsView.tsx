import { useEffect, useMemo, useState } from "react";
import { inDemo } from "../../api";
import { loadCreditsData, type LoadedCredits, type ShippedPackage } from "../../credits";

type EcoFilter = "all" | "rust" | "npm";

export default function CreditsView() {
  const [data, setData] = useState<LoadedCredits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pkgQuery, setPkgQuery] = useState("");
  const [eco, setEco] = useState<EcoFilter>("all");
  const [openLicenseId, setOpenLicenseId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadCreditsData()
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, []);

  const packagesByLicenseId = useMemo(() => {
    const map = new Map<string, ShippedPackage[]>();
    if (!data) return map;
    for (const pkg of data.generated.packages) {
      for (const lid of pkg.licenseTextIds) {
        let arr = map.get(lid);
        if (!arr) {
          arr = [];
          map.set(lid, arr);
        }
        arr.push(pkg);
      }
    }
    return map;
  }, [data]);

  const filteredPackages = useMemo(() => {
    if (!data) return [];
    const terms = pkgQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return data.generated.packages.filter((p) => {
      if (eco !== "all" && p.ecosystem !== eco) return false;
      if (terms.length === 0) return true;
      const hay = `${p.name} ${p.version} ${p.license} ${p.ecosystem} ${p.scopes.join(" ")}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [data, pkgQuery, eco]);

  if (error) {
    return <div className="notice error">Could not load credits data: {error}</div>;
  }
  if (!data) {
    return <div className="small muted">Loading credits and package licenses…</div>;
  }

  const { curated, generated } = data;

  const jumpToLicense = (id: string) => {
    setOpenLicenseId(id);
    window.setTimeout(() => {
      const el = document.getElementById(`credits-${id}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 30);
  };

  return (
    <div className="credits-page">
      <p>{curated.intro}</p>

      <h2>Projects, data, and research</h2>
      <h3>Used now</h3>
      <div className="credits-table-wrap">
        <table className="credits-table">
          <thead>
            <tr>
              <th>Project</th>
              <th>What SpoolBook uses it for</th>
              <th>License</th>
            </tr>
          </thead>
          <tbody>
            {curated.usedNow.map((p) => (
              <tr key={p.name}>
                <td>
                  {p.url && !inDemo ? (
                    <a href={p.url} target="_blank" rel="noreferrer">{p.name}</a>
                  ) : (
                    <strong>{p.name}</strong>
                  )}
                </td>
                <td>{p.role}</td>
                <td className="credits-lic-col">{p.license}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>Planned</h3>
      <p className="small muted">
        Not yet bundled or active in SpoolBook. Listed here so our direction and licenses stay clear before anything ships.
      </p>
      <div className="credits-table-wrap">
        <table className="credits-table">
          <thead>
            <tr>
              <th>Project</th>
              <th>Planned role</th>
              <th>License</th>
            </tr>
          </thead>
          <tbody>
            {curated.planned.map((p) => (
              <tr key={p.name}>
                <td>
                  {p.url && !inDemo ? (
                    <a href={p.url} target="_blank" rel="noreferrer">{p.name}</a>
                  ) : (
                    <strong>{p.name}</strong>
                  )}
                </td>
                <td>{p.role}</td>
                <td className="credits-lic-col">{p.license}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>Community research</h3>
      <p className="small">
        Printer and protocol support also drew on community research from{" "}
        {curated.research.map((r, i) => (
          <span key={r.name}>
            {i > 0 && (i === curated.research.length - 1 ? ", and " : ", ")}
            {r.url && !inDemo ? (
              <a href={r.url} target="_blank" rel="noreferrer">{r.name}</a>
            ) : (
              r.name
            )}
          </span>
        ))}
        .
      </p>

      <h2>Artwork</h2>
      <p>{curated.artwork.intro}</p>
      <ul>
        {curated.artwork.items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
      <p className="small muted">{curated.artwork.note}</p>

      <h2>Shipped packages</h2>
      <p className="small muted">
        {generated.stats.totalPackages.toLocaleString()} shipped runtime packages ({generated.stats.rustPackages.toLocaleString()} Rust, {generated.stats.npmPackages.toLocaleString()} npm) with {generated.stats.uniqueLicenseTexts.toLocaleString()} deduplicated license and copyright texts. Build-only and test-only dependencies are excluded.
      </p>

      <div className="credits-pkg-controls">
        <input
          type="search"
          className="search"
          placeholder="Filter packages by name or license…"
          aria-label="Filter shipped packages"
          value={pkgQuery}
          onChange={(e) => setPkgQuery(e.target.value)}
        />
        <div className="seg" role="group" aria-label="Package ecosystem">
          <button type="button" className={eco === "all" ? "on" : ""} onClick={() => setEco("all")}>
            All ({generated.stats.totalPackages})
          </button>
          <button type="button" className={eco === "rust" ? "on" : ""} onClick={() => setEco("rust")}>
            Rust ({generated.stats.rustPackages})
          </button>
          <button type="button" className={eco === "npm" ? "on" : ""} onClick={() => setEco("npm")}>
            npm ({generated.stats.npmPackages})
          </button>
        </div>
      </div>

      <details open={pkgQuery.trim().length > 0} className="credits-disclosure">
        <summary>
          Package list ({filteredPackages.length.toLocaleString()} {filteredPackages.length === 1 ? "package" : "packages"})
        </summary>
        <div className="credits-table-wrap">
          <table className="credits-table credits-pkg-table">
            <thead>
              <tr>
                <th>Package</th>
                <th>Version</th>
                <th>License</th>
                <th>Text</th>
              </tr>
            </thead>
            <tbody>
              {filteredPackages.map((p) => (
                <tr key={`${p.ecosystem}:${p.name}@${p.version}`}>
                  <td>
                    {p.url && !inDemo ? (
                      <a href={p.url} target="_blank" rel="noreferrer">{p.name}</a>
                    ) : (
                      p.name
                    )}{" "}
                    <span className="credits-eco-tag">{p.ecosystem}</span>
                    {p.scopes.includes("step-helper") && !p.scopes.includes("app") && (
                      <span className="credits-eco-tag">step</span>
                    )}
                    {p.authors && p.authors.length > 0 && (
                      <div className="small muted">{p.authors.join(", ")}</div>
                    )}
                  </td>
                  <td className="mono small">{p.version}</td>
                  <td className="credits-lic-col">{p.license || "Not declared"}</td>
                  <td>
                    {p.licenseTextIds.map((lid, i) => (
                      <span key={lid}>
                        {i > 0 && ", "}
                        <button type="button" className="linkish small" onClick={() => jumpToLicense(lid)}>
                          License {i + 1}
                        </button>
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <h3>License and copyright texts</h3>
      <p className="small muted">
        Shared license texts appear once below with the list of packages that include them.
      </p>
      <div className="credits-license-list">
        {generated.licenseTexts.map((lic) => {
          const sharedBy = packagesByLicenseId.get(lic.id) ?? [];
          const isOpen = openLicenseId === lic.id;
          return (
            <details
              key={lic.id}
              id={`credits-${lic.id}`}
              className="credits-license-item"
              open={isOpen}
              onToggle={(e) => {
                if ((e.currentTarget as HTMLDetailsElement).open) {
                  setOpenLicenseId(lic.id);
                } else if (openLicenseId === lic.id) {
                  setOpenLicenseId(null);
                }
              }}
            >
              <summary>
                <span className="credits-license-title">{lic.title || lic.id}</span>
                <span className="small muted">
                  {" "}({sharedBy.length} {sharedBy.length === 1 ? "package" : "packages"})
                </span>
              </summary>
              <div className="credits-license-body">
                <div className="small muted credits-shared-by">
                  <strong>Packages:</strong>{" "}
                  {sharedBy.map((p) => `${p.name} ${p.version}`).join(", ")}
                </div>
                <pre className="credits-license-pre">{lic.text}</pre>
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}
