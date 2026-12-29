import { useEffect, useState } from "react";
import { api } from "../api";
import {
  describePortCheck,
  formatPortLabel,
  movedPortNotice,
  validatePortInput,
  type HubPorts,
  type HubPortsChange,
} from "../servicePorts.pure";

type ServiceMode = "auto" | "chosen" | "off";

function modeFromUse(use: HubPorts["hub"]): ServiceMode {
  if (use.off) return "off";
  if (use.chosen != null) return "chosen";
  return "auto";
}

export default function ServicePortsSettings({
  onChanged,
}: {
  onChanged?: (ports: HubPorts) => void;
}) {
  const [ports, setPorts] = useState<HubPorts | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [hubMode, setHubMode] = useState<ServiceMode>("auto");
  const [hubInput, setHubInput] = useState("");
  const [hubCheck, setHubCheck] = useState<string | null>(null);

  const [bridgeMode, setBridgeMode] = useState<ServiceMode>("auto");
  const [bridgeInput, setBridgeInput] = useState("");
  const [bridgeCheck, setBridgeCheck] = useState<string | null>(null);

  const [suggest, setSuggest] = useState<{ target: "hub" | "bridge"; port: number } | null>(null);
  const suggestBtn = (target: "hub" | "bridge") =>
    suggest?.target === target && (target === "hub" ? hubCheck : bridgeCheck) ? (
      <button
        type="button"
        className="btn small"
        onClick={() => {
          (target === "hub" ? setHubInput : setBridgeInput)(String(suggest.port));
          (target === "hub" ? setHubCheck : setBridgeCheck)(null);
          setSuggest(null);
        }}
      >
        Use {suggest.port}
      </button>
    ) : null;

  const applyLoaded = (next: HubPorts) => {
    setPorts(next);
    setHubMode(modeFromUse(next.hub) === "off" ? "auto" : modeFromUse(next.hub));
    setHubInput(next.hub.chosen != null ? String(next.hub.chosen) : "");
    setBridgeMode(modeFromUse(next.bridge));
    setBridgeInput(next.bridge.chosen != null ? String(next.bridge.chosen) : "");
    onChanged?.(next);
  };

  useEffect(() => {
    let alive = true;
    api
      .hubPorts()
      .then((res) => {
        if (!alive) return;
        applyLoaded(res);
      })
      .catch((e) => {
        if (!alive) return;
        setError(String(e instanceof Error ? e.message : e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const checkPort = async (target: "hub" | "bridge") => {
    setError(null);
    setStatusNote(null);
    const raw = target === "hub" ? hubInput : bridgeInput;
    setSuggest(null);
    const setMsg = target === "hub" ? setHubCheck : setBridgeCheck;
    const parsed = validatePortInput(raw, { allowOff: false });
    if (!parsed.ok || typeof parsed.value !== "number") {
      setMsg(parsed.ok ? "Enter a port number first to check it." : parsed.message);
      return;
    }
    try {
      const res = await api.hubPortsCheck(parsed.value);
      setMsg(describePortCheck(parsed.value, res));
      setSuggest(res.free || !res.suggest ? null : { target, port: res.suggest });
    } catch (e) {
      setMsg(String(e instanceof Error ? e.message : e));
    }
  };

  const handleSave = async () => {
    setError(null);
    setStatusNote(null);
    setHubCheck(null);
    setBridgeCheck(null);

    const hubVal =
      hubMode === "auto"
        ? validatePortInput("auto", { allowOff: false })
        : validatePortInput(hubInput, { allowOff: false });
    if (!hubVal.ok || hubVal.value === "off") {
      setError(hubVal.ok ? "The Hub port cannot be turned off." : hubVal.message);
      return;
    }

    const otherHubPort = typeof hubVal.value === "number" ? hubVal.value : ports?.hub.using ?? null;
    const bridgeVal =
      bridgeMode === "off"
        ? { ok: true as const, value: "off" as const }
        : bridgeMode === "auto"
          ? { ok: true as const, value: "auto" as const }
          : validatePortInput(bridgeInput, { allowOff: true, otherPort: otherHubPort });
    if (!bridgeVal.ok) {
      setError(bridgeVal.message);
      return;
    }

    if (typeof hubVal.value === "number" && typeof bridgeVal.value === "number" && hubVal.value === bridgeVal.value) {
      setError(`Hub and Slicer bridge cannot use the same port (${hubVal.value}).`);
      return;
    }

    const change: HubPortsChange = {
      hub: hubVal.value,
      bridge: bridgeVal.value,
    };

    setSaving(true);
    try {
      const next = await api.hubPortsSet(change);
      applyLoaded(next);
      setStatusNote("Saved. If the Hub is running, it restarts on the updated ports.");
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  };

  const handleForgetOld = async () => {
    setError(null);
    setStatusNote(null);
    setSaving(true);
    try {
      const next = await api.hubPortsSet({ forget_old: true });
      applyLoaded(next);
      setStatusNote("Old ports forgotten.");
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="small muted">Loading port settings…</p>;
  }

  const notice = ports ? movedPortNotice(ports) : null;

  return (
    <>
      <p className="small muted" style={{ marginTop: 0 }}>
        Choose which local ports this computer uses for the Hub and Slicer bridge. Changing a port restarts the Hub if it is running.
      </p>

      {notice && (
        <div className="notice" role="status" style={{ marginBottom: 12 }}>
          {notice}
        </div>
      )}

      {error && (
        <div className="notice" role="alert" style={{ marginBottom: 12 }}>
          {error}
        </div>
      )}

      {statusNote && (
        <div className="small muted" role="status" style={{ marginBottom: 12 }}>
          {statusNote}
        </div>
      )}

      <div className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0 }}>Hub port</h2>
          {ports && <span className="small muted">{formatPortLabel(ports.hub)}</span>}
        </div>
        <div className="seg" style={{ marginTop: 10 }}>
          <button
            type="button"
            className={hubMode === "auto" ? "on" : ""}
            onClick={() => {
              setHubMode("auto");
              setHubCheck(null);
            }}
          >
            Automatic
          </button>
          <button
            type="button"
            className={hubMode === "chosen" ? "on" : ""}
            onClick={() => {
              setHubMode("chosen");
              if (!hubInput && ports?.hub.using != null) setHubInput(String(ports.hub.using));
            }}
          >
            Choose a port
          </button>
        </div>
        {hubMode === "chosen" && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
            <input
              type="text"
              inputMode="numeric"
              aria-label="Hub port number"
              placeholder={String(ports?.hub.automatic[0] ?? 443)}
              value={hubInput}
              onChange={(e) => {
                setHubInput(e.target.value);
                setHubCheck(null);
              }}
              style={{ width: 120 }}
            />
            <button type="button" className="btn small" onClick={() => checkPort("hub")}>
              Check port
            </button>
            {hubCheck && <span className="small muted" role="status">{hubCheck}</span>}
            {suggestBtn("hub")}
          </div>
        )}
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0 }}>Slicer bridge port</h2>
          {ports && <span className="small muted">{formatPortLabel(ports.bridge)}</span>}
        </div>
        <div className="seg" style={{ marginTop: 10 }}>
          <button
            type="button"
            className={bridgeMode === "auto" ? "on" : ""}
            onClick={() => {
              setBridgeMode("auto");
              setBridgeCheck(null);
            }}
          >
            Automatic
          </button>
          <button
            type="button"
            className={bridgeMode === "chosen" ? "on" : ""}
            onClick={() => {
              setBridgeMode("chosen");
              if (!bridgeInput && ports?.bridge.using != null) setBridgeInput(String(ports.bridge.using));
            }}
          >
            Choose a port
          </button>
          <button
            type="button"
            className={bridgeMode === "off" ? "on" : ""}
            onClick={() => {
              setBridgeMode("off");
              setBridgeCheck(null);
            }}
          >
            Off
          </button>
        </div>
        {bridgeMode === "chosen" && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, flexWrap: "wrap" }}>
            <input
              type="text"
              inputMode="numeric"
              aria-label="Slicer bridge port number"
              placeholder={String(ports?.bridge.automatic[0] ?? 7130)}
              value={bridgeInput}
              onChange={(e) => {
                setBridgeInput(e.target.value);
                setBridgeCheck(null);
              }}
              style={{ width: 120 }}
            />
            <button type="button" className="btn small" onClick={() => checkPort("bridge")}>
              Check port
            </button>
            {bridgeCheck && <span className="small muted" role="status">{bridgeCheck}</span>}
            {suggestBtn("bridge")}
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 16 }}>
        <button type="button" className="btn primary" disabled={saving} onClick={handleSave}>
          {saving ? "Saving…" : "Save ports"}
        </button>
      </div>

      {ports && ports.old.length > 0 && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Previous ports</h2>
          <div className="small muted" style={{ marginBottom: 8 }}>
            Keeping old ports lets paired devices find the Hub while they move to the new port.
          </div>
          <ul style={{ margin: "0 0 10px 18px", padding: 0 }}>
            {ports.old.map((p) => (
              <li key={p} className="small">
                Port {p} {ports.old_answering.includes(p) ? "(answering)" : "(not answering)"}
              </li>
            ))}
          </ul>
          <button type="button" className="btn small" disabled={saving} onClick={handleForgetOld}>
            Forget old ports
          </button>
        </div>
      )}
    </>
  );
}
