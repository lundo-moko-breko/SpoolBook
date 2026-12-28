import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useState } from "react";
import { api, inDemo, inHub } from "../api";
import { isAllowedModelSiteUrl, MODEL_SITE_LABELS, webPageUrl } from "../modelSitePolicy";
import { native } from "../native";
import { onSiteDownload, type SiteDownload } from "../siteDownloads";

interface SiteRow {
  id: string;
  name: string;
  url: string;
  open: boolean;
  page?: string | null;
}

const ABOUT: Record<string, string> = {
  makerworld: "Bambu Lab's site. Use a model's Download button (not Open in Bambu Studio).",
  printables: "Prusa's site. Download single files or the whole model as a .zip.",
  thingiverse: "The big original. Downloads come as a .zip of the model's files.",
  thangs: "Search across many sites, with geometric search.",
  cults3d: "Free and paid models. Paid ones download after you buy them.",
  myminifactory: "Tabletop and figures, free and paid.",
};

/** Model sites (spec "Portals"): browse a site in its own window, and downloads come to the Vault. */
export default function SitesPage() {
  if (inDemo) {
    return (
      <>
        <div className="page-head">
          <h1>Model sites</h1>
        <PageHelpLink slug="vault-and-models" heading="model-sites" />
        </div>
        <div className="grid-wrap sites-wrap">
          <p className="muted">Not in the demo.</p>
        </div>
      </>
    );
  }
  return <SitesPageInner />;
}

function SitesPageInner() {
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [other, setOther] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  const [last, setLast] = useState<SiteDownload | null>(null);

  const load = () => api.portalSites().then(setSites).catch((e) => setError(String(e).replace(/^Error: /, "")));
  useEffect(() => {
    load();
    const t = window.setInterval(load, 4000);
    const off = onSiteDownload((d) => d && setLast(d));
    return () => {
      window.clearInterval(t);
      off();
    };
  }, []);

  // The iPhone app opens sites in its own sheet and sends downloads to the Vault.
  const sheet = inHub && typeof native()?.openSite === "function";
  const open = async (site: string, url?: string) => {
    setError(null);
    setBlockedUrl(null);
    if (url !== undefined && !webPageUrl(url)) {
      setError("That isn't a web address. It starts with https://");
      return;
    }
    try {
      if (sheet) {
        const row = sites.find((s) => s.id === site);
        const target = url ?? row?.url ?? "";
        if (!isAllowedModelSiteUrl(target)) {
          setBlockedUrl(webPageUrl(target));
          return;
        }
        await native()!.openSite!(target, row?.name ?? "");
        return;
      }
      await api.portalOpen(site, url);
      load();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  const go = (site: string, how: "back" | "forward" | "reload" | "home") => api.portalGo(site, how).catch((e) => setError(String(e).replace(/^Error: /, "")));

  return (
    <>
      <div className="page-head">
        <h1>Model sites</h1>
      </div>
      <div className="grid-wrap sites-wrap">
        <p className="muted">
          {sheet
            ? "Each site opens in a sheet over SpoolBook. Sign in and browse as usual. When you download a model, it goes straight to your Vault for Incoming review, with the model's page kept as its source so the designer gets credit."
            : inHub
            ? "Browse a model site, then bring what you download into the Vault on a computer. Downloads from here go to your phone's own downloads."
            : "Each site opens in its own SpoolBook window. Sign in and browse as usual. When you download a model, SpoolBook keeps the file and opens Add model, with the model's page kept as its source so the designer gets credit."}
        </p>
        {error && <div className="notice error">{error}</div>}
        {last && !last.ok && <div className="notice error">The download of {last.name || "a file"} from {last.site_name} didn't finish. Try it again on the site.</div>}
        <div className="sites-grid">
          {sites.map((s) => (
            <div key={s.id} className={`card site-card ${s.open ? "open" : ""}`}>
              <div className="site-name">{s.name}</div>
              <div className="muted small">{ABOUT[s.id]}</div>
              {s.open && !inHub && s.page && <div className="muted small site-page" title={s.page}>{s.page.replace(/^https?:\/\//, "")}</div>}
              <div className="site-btns">
                {inHub && !sheet ? (
                  <a className="btn primary" href={s.url} target="_blank" rel="noreferrer">Open</a>
                ) : (
                  <button className="btn primary" onClick={() => open(s.id)}>{s.open ? "Show" : "Open"}</button>
                )}
                {s.open && !inHub && (
                  <>
                    <button className="btn small-btn" title="Back" onClick={() => go(s.id, "back")}>‹</button>
                    <button className="btn small-btn" title="Forward" onClick={() => go(s.id, "forward")}>›</button>
                    <button className="btn small-btn" title="Reload" onClick={() => go(s.id, "reload")}>↻</button>
                    <button className="btn small-btn" title="Home page" onClick={() => go(s.id, "home")}>Home</button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
        {(!inHub || sheet) && (
          <div className="card site-other">
            <b>{sheet ? "Paste a model's link" : "Another site, or a model's page"}</b>
            <div className="muted small">
              {sheet
                ? `Works with ${MODEL_SITE_LABELS}. It opens in a sheet that catches downloads the same way.`
                : "Paste a link. It opens in a window that catches downloads the same way."}
            </div>
            <div className="site-btns">
              <input className="search" type="url" placeholder="https://" value={other} onChange={(e) => { setOther(e.target.value); setBlockedUrl(null); }} onKeyDown={(e) => e.key === "Enter" && other.trim() && open(siteFor(other, sites), other.trim())} />
              <button className="btn" disabled={!/^https?:\/\/\S+$/.test(other.trim())} onClick={() => open(siteFor(other, sites), other.trim())}>Open</button>
            </div>
            {sheet && blockedUrl && (
              <div className="notice" style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>SpoolBook only opens {MODEL_SITE_LABELS} here.</span>
                <a className="btn small-btn" href={blockedUrl} target="_blank" rel="noreferrer">Open in browser</a>
              </div>
            )}
          </div>
        )}
        <p className="muted small">SpoolBook shows the sites' own pages and never copies their listings. Your sign-ins stay on this {inHub ? "device" : "computer"}.</p>
      </div>
    </>
  );
}

/** A pasted link opens in its site's window when SpoolBook knows the site. */
function siteFor(url: string, sites: SiteRow[]): string {
  try {
    const host = new URL(url.trim()).hostname.replace(/^www\./, "");
    return sites.find((s) => new URL(s.url).hostname.replace(/^www\./, "") === host)?.id ?? "other";
  } catch {
    return "other";
  }
}
