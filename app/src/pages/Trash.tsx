import PageHelpLink from "../components/PageHelpLink";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { showWhen } from "../time";
import type { TrashItem } from "../types";
import { useWorkshop } from "../workshop";

type KindFilter = "all" | TrashItem["kind"];

function formatSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

function kindLabel(kind: TrashItem["kind"]): string {
  switch (kind) {
    case "vault_model":
      return "Vault model";
    case "vault_file":
      return "Vault file";
    case "media_picture":
      return "Picture";
    case "media_timelapse":
      return "Timelapse";
    case "unknown":
      return "Unknown";
  }
}

function TrashThumb(props: { item: TrashItem; covers: Record<string, string> }) {
  const thumb =
    (props.item.thumbnail && props.covers[props.item.thumbnail]) ??
    (props.item.thumbnail?.startsWith("data:") ? props.item.thumbnail : null) ??
    (props.item.artifact_id ? props.covers[props.item.artifact_id] : null);
  if (thumb) {
    return (
      <div className="trash-thumb">
        <img src={thumb} alt="" loading="lazy" />
      </div>
    );
  }
  return (
    <div className="trash-thumb trash-thumb-ph" aria-hidden="true">
      {props.item.kind === "vault_model"
        ? "▱"
        : props.item.kind === "vault_file"
          ? "📄"
          : props.item.kind === "media_timelapse"
            ? "▶"
            : props.item.kind === "unknown"
              ? "⚠"
              : "🖼"}
    </div>
  );
}

export default function TrashPage() {
  const ws = useWorkshop();
  const [items, setItems] = useState<TrashItem[]>([]);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<KindFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.trashList();
      setItems(res.items ?? []);
      setCovers(res.covers ?? {});
      setVaultError(res.vault_error ?? null);
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, ws.status?.library?.id]);

  const counts = useMemo(() => {
    let models = 0;
    let vault = 0;
    let pic = 0;
    let tl = 0;
    let totalSize = 0;
    for (const it of items) {
      if (it.kind === "vault_model") models++;
      else if (it.kind === "vault_file") vault++;
      else if (it.kind === "media_picture") pic++;
      else if (it.kind === "media_timelapse") tl++;
      if (it.size && it.size > 0) totalSize += it.size;
    }
    return {
      all: items.length,
      vault_model: models,
      vault_file: vault,
      media_picture: pic,
      media_timelapse: tl,
      totalSize,
    };
  }, [items]);

  const shown = useMemo(
    () => (filter === "all" ? items : items.filter((it) => it.kind === filter)),
    [items, filter],
  );

  const keyOf = (it: TrashItem) => `${it.kind}:${it.id}:${it.trash_name ?? ""}`;

  const restore = async (it: TrashItem) => {
    const k = keyOf(it);
    setBusyId(k);
    setError(null);
    setNote(null);
    try {
      await api.trashRestore(it);
      setItems((prev) => prev.filter((x) => keyOf(x) !== k));
      setNote(`Restored “${it.title}”.`);
      void ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusyId(null);
    }
  };

  const deleteNow = async (it: TrashItem) => {
    const k = keyOf(it);
    setBusyId(k);
    setError(null);
    setNote(null);
    try {
      await api.trashDelete(it);
      setItems((prev) => prev.filter((x) => keyOf(x) !== k));
      setConfirmDeleteKey(null);
      setNote(`Permanently deleted “${it.title}”.`);
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusyId(null);
    }
  };

  const emptyAll = async () => {
    setEmptying(true);
    setError(null);
    setNote(null);
    try {
      const res = await api.trashEmpty();
      setConfirmEmpty(false);
      if (res.vault_error) {
        setVaultError(res.vault_error);
        setItems((prev) => prev.filter((it) => it.kind === "vault_file" || it.kind === "vault_model"));
        setNote("Emptied media trash, but Vault trash could not be reached.");
      } else {
        setItems([]);
        setCovers({});
        setVaultError(null);
        setNote(res.removed === 1 ? "Emptied 1 item from Trash." : `Emptied ${res.removed} items from Trash.`);
      }
    } catch (e) {
      setError(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setEmptying(false);
    }
  };

  return (
    <div className="page trash-page">
      <div className="page-head">
        <div>
          <div className="page-title-row">
            <h1>Trash</h1>
            <PageHelpLink slug="vault-and-models" heading="trash" />
          </div>
          <p className="muted">Media items are removed after 30 days. Vault models and files stay until you delete them.</p>
        </div>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn danger"
          disabled={loading || items.length === 0 || emptying}
          onClick={() => setConfirmEmpty(true)}
        >
          Empty trash{items.length > 0 ? ` (${items.length})` : ""}
        </button>
      </div>

      {confirmEmpty && (
        <div className="notice error" role="alert" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ flex: 1 }}>
            Permanently delete all {items.length} item{items.length === 1 ? "" : "s"} in Trash
            {counts.vault_model > 0
              ? ` (including ${counts.vault_model} model${counts.vault_model === 1 ? "" : "s"})`
              : ""}
            {counts.totalSize > 0 ? `, freeing ${formatSize(counts.totalSize)}` : ""}? This cannot be undone.
          </span>
          <button type="button" className="btn small-btn danger" disabled={emptying} onClick={emptyAll}>
            {emptying ? "Emptying…" : `Delete all ${items.length}`}
          </button>
          <button type="button" className="btn small-btn" disabled={emptying} onClick={() => setConfirmEmpty(false)}>
            Cancel
          </button>
        </div>
      )}

      {vaultError && <div className="notice warn" role="status">{vaultError}</div>}
      {error && <div className="notice error">{error}</div>}
      {note && <div className="notice">{note}</div>}

      <div className="chips" role="group" aria-label="Filter trash by kind" style={{ marginBottom: 14 }}>
        {([
          ["all", `All (${counts.all})`],
          ["vault_model", `Vault models (${counts.vault_model})`],
          ["vault_file", `Vault files (${counts.vault_file})`],
          ["media_picture", `Pictures (${counts.media_picture})`],
          ["media_timelapse", `Timelapses (${counts.media_timelapse})`],
        ] as [KindFilter, string][]).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`chip ${filter === id ? "on" : ""}`}
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="muted">Loading Trash…</p>
      ) : shown.length === 0 ? (
        <div className="empty-state">
          <p>{items.length === 0 ? "Trash is empty." : "No items of this kind in Trash."}</p>
        </div>
      ) : (
        <div className="trash-list">
          {shown.map((it) => {
            const k = keyOf(it);
            const isBusy = busyId === k;
            const confirming = confirmDeleteKey === k;
            const retention =
              it.kind === "vault_file" || it.kind === "vault_model"
                ? "Kept until you delete it"
                : it.days_left != null
                  ? `${it.days_left} day${it.days_left === 1 ? "" : "s"} left`
                  : "";
            return (
              <div key={k} className="card trash-row">
                <TrashThumb item={it} covers={covers} />
                <div className="trash-row-body">
                  <div className="trash-row-head">
                    <b>{it.title}</b>
                    <span className="tag">{kindLabel(it.kind)}</span>
                  </div>
                  <div className="small muted">
                    {[
                      it.from ? (it.from.startsWith("Vault") ? it.from : `From ${it.from}`) : "",
                      it.files_count != null ? `${it.files_count} file${it.files_count === 1 ? "" : "s"}` : "",
                      it.linked ? "Linked: only the entry" : "",
                      it.deleted_at ? `Deleted ${showWhen(it.deleted_at)}` : "",
                      retention,
                      formatSize(it.size),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {confirming && (
                    <div className="small warn-text" style={{ marginTop: 6 }}>
                      Permanently delete “{it.title}”? This cannot be undone.
                    </div>
                  )}
                </div>
                <div className="trash-row-actions">
                  {confirming ? (
                    <>
                      <button type="button" className="btn small-btn danger" disabled={isBusy} onClick={() => deleteNow(it)}>
                        {isBusy ? "Deleting…" : "Delete permanently"}
                      </button>
                      <button type="button" className="btn small-btn" disabled={isBusy} onClick={() => setConfirmDeleteKey(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      {it.kind !== "unknown" && (
                        <button type="button" className="btn small-btn primary" disabled={isBusy} onClick={() => restore(it)}>
                          {isBusy ? "Restoring…" : "Restore"}
                        </button>
                      )}
                      <button type="button" className="btn small-btn danger" disabled={isBusy} onClick={() => setConfirmDeleteKey(k)}>
                        Delete now
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
