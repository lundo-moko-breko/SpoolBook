/** A model file just downloaded in a model site's window (or made in Print setup), waiting for Add model. */
export interface SiteDownload {
  site: string;
  site_name: string;
  path: string;
  name: string;
  /** The page it came from: the model's page, kept as its source. */
  page: string;
  ok: boolean;
  /** Anything to know about the file before it is added. */
  note?: string;
}

let pending: SiteDownload | null = null;
const subs = new Set<(d: SiteDownload | null) => void>();

export function setSiteDownload(d: SiteDownload | null) {
  pending = d;
  subs.forEach((f) => f(d));
}

/** Takes the waiting download (once). */
export function takeSiteDownload(): SiteDownload | null {
  const d = pending;
  pending = null;
  return d;
}

export function onSiteDownload(f: (d: SiteDownload | null) => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}
