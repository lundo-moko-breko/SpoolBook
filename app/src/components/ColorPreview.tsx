import { useEffect, useMemo, useRef, useState } from "react";
import type * as ThreeNS from "three";
import { api } from "../api";
import {
  comparisonVariants,
  detectCmykSlots,
  normalizeHex,
  normalizeShares,
  previewColors,
  type PreviewChanges,
} from "../mixing/preview";
import {
  bedCenter,
  buildMeshColorBuckets,
  colorForObject,
  plateObjects,
  transformToMatrix4Elements,
} from "../projectView";
import type { ProjectView, ProjectViewFilament, Reagent, SpoolRecord } from "../types";

export interface CachedPreviewMesh {
  floats: Float32Array;
  colors?: Uint8Array;
}

const ESTIMATE_NOTICE =
  "Colors on screen are an estimate. Printed mixes depend on the filament, layer height and light.";

function isMix(f: ProjectViewFilament): boolean {
  return (f.filaments?.length ?? 0) > 1;
}

function slotDisplayName(f: ProjectViewFilament): string {
  if (isMix(f)) {
    return `Mix of ${f.filaments!.join(", ")}`;
  }
  return f.name || f.kind || `Filament ${f.index}`;
}

/**
 * Interactive color preview (read-only: never modifies the project, Vault, or library).
 *
 * Uses ONE WebGL renderer, ONE shared BufferGeometry per (object, filament), and
 * ONE MeshStandardMaterial per filament index. In Step 1 (Compare), renders four
 * viewports with scissor rectangles, updating material colors right before each
 * draw so all four views turn together without duplicating geometries.
 */
export default function ColorPreview(props: {
  view: ProjectView;
  activePlate: number;
  meshes: Map<string, CachedPreviewMesh>;
  onClose: () => void;
}) {
  const { view, activePlate, meshes, onClose } = props;
  const detected = useMemo(() => detectCmykSlots(view), [view]);
  const [step, setStep] = useState<"compare" | "play">(() => (detected ? "compare" : "play"));

  // Step 1: CMYK slot mapping (users can correct which slot is which).
  const [cyanSlot, setCyanSlot] = useState<number>(detected?.cyan ?? 1);
  const [magentaSlot, setMagentaSlot] = useState<number>(detected?.magenta ?? 2);
  const [yellowSlot, setYellowSlot] = useState<number>(detected?.yellow ?? 3);
  const [fourthSlot, setFourthSlot] = useState<number>(detected?.fourth ?? 4);
  const [slotChosen, setSlotChosen] = useState<boolean>(!(detected?.needsChoice ?? false));

  // Step 2: live color edits + undo history.
  const [changes, setChanges] = useState<PreviewChanges>({});
  const [history, setHistory] = useState<PreviewChanges[]>([]);
  const [holdingCompare, setHoldingCompare] = useState(false);
  const [selectedFilament, setSelectedFilament] = useState<number | null>(null);

  // Optional read-only list of user spools for the "Pick a spool" dropdown.
  const [spools, setSpools] = useState<SpoolRecord[]>([]);
  const [reagentsById, setReagentsById] = useState<Map<string, Reagent>>(new Map());

  useEffect(() => {
    if (step !== "play") return;
    let gone = false;
    Promise.all([
      api.listRecords<SpoolRecord>("spool").then((r) => r.records.map((x) => x.record)).catch(() => [] as SpoolRecord[]),
      api.reagents().then((r) => r.reagents.map((x) => x.reagent)).catch(() => [] as Reagent[]),
    ]).then(([sp, fl]) => {
      if (gone) return;
      setSpools(sp.filter((s) => !s.emptied));
      const map = new Map<string, Reagent>();
      for (const f of fl) map.set(f.id, f);
      setReagentsById(map);
    });
    return () => {
      gone = true;
    };
  }, [step]);

  const baseFilaments = useMemo(() => view.filaments.filter((f) => !isMix(f)), [view.filaments]);

  const plateObjs = useMemo(() => plateObjects(view, activePlate), [view, activePlate]);
  const usedFilamentIndexes = useMemo(() => {
    const used = new Set<number>();
    for (const obj of plateObjs) {
      if (obj.filament) used.add(obj.filament);
      for (const p of obj.painted_colors ?? []) {
        const mapped = view.paintRemap && p > 0 ? (view.paintRemap[p - 1] ?? p) : p;
        if (mapped > 0) used.add(mapped);
      }
    }
    // Include component filaments of any used mix so users can edit them too.
    for (const f of view.filaments) {
      if (used.has(f.index) && isMix(f)) {
        for (const c of f.filaments ?? []) used.add(c);
      }
    }
    if (used.size === 0) {
      for (const f of view.filaments) used.add(f.index);
    }
    return used;
  }, [plateObjs, view]);

  const visibleFilaments = useMemo(
    () => view.filaments.filter((f) => usedFilamentIndexes.has(f.index)),
    [view.filaments, usedFilamentIndexes],
  );

  const variants = useMemo(
    () => comparisonVariants(view, fourthSlot),
    [view, fourthSlot],
  );

  const playResult = useMemo(
    () => (holdingCompare ? previewColors(view, {}) : previewColors(view, changes)),
    [view, changes, holdingCompare],
  );

  const pushChanges = (next: PreviewChanges) => {
    setHistory((h) => [...h.slice(-19), changes]);
    setChanges(next);
  };

  const setBaseColor = (index: number, hex: string) => {
    pushChanges({
      ...changes,
      colors: { ...(changes.colors ?? {}), [index]: normalizeHex(hex) },
    });
  };

  const setMixComponents = (mixIndex: number, comps: number[]) => {
    const existing = changes.mixes?.[mixIndex];
    const fileMix = view.filaments.find((f) => f.index === mixIndex);
    const { shares } = normalizeShares(existing?.shares ?? fileMix?.shares, comps.length);
    pushChanges({
      ...changes,
      mixes: { ...(changes.mixes ?? {}), [mixIndex]: { filaments: comps, shares } },
    });
  };

  const setMixShare = (mixIndex: number, partIdx: number, pctValue: number, comps: number[]) => {
    const clamped = Math.max(0, Math.min(100, pctValue));
    const current = changes.mixes?.[mixIndex]?.shares
      ?? view.filaments.find((f) => f.index === mixIndex)?.shares
      ?? Array(comps.length).fill(1 / comps.length);
    const next = [...current];
    if (next.length !== comps.length) {
      next.length = comps.length;
      next.fill(1 / comps.length);
    }
    const othersIdx = next.map((_, i) => i).filter((i) => i !== partIdx);
    const targetFrac = clamped / 100;
    const rem = Math.max(0, 1 - targetFrac);
    const othersSum = othersIdx.reduce((sum, i) => sum + (next[i] > 0 ? next[i] : 0), 0);
    next[partIdx] = targetFrac;
    for (const i of othersIdx) {
      next[i] = othersSum > 0 ? (Math.max(0, next[i]) / othersSum) * rem : rem / othersIdx.length;
    }
    pushChanges({
      ...changes,
      mixes: { ...(changes.mixes ?? {}), [mixIndex]: { filaments: comps, shares: next } },
    });
  };

  const undo = () => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setChanges(prev);
  };

  const resetAll = () => {
    if (Object.keys(changes.colors ?? {}).length === 0 && Object.keys(changes.mixes ?? {}).length === 0) return;
    pushChanges({});
  };

  // --- Shared-geometry Three.js renderer ---
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const materialsRef = useRef<Map<number, ThreeNS.MeshStandardMaterial>>(new Map());
  const drawRef = useRef<() => void>(() => {});
  const stepRef = useRef(step);
  const variantsRef = useRef(variants);
  const playResultRef = useRef(playResult);
  stepRef.current = step;
  variantsRef.current = variants;
  playResultRef.current = playResult;

  // Trigger a redraw whenever colors or step change (no mesh rebuild!).
  useEffect(() => {
    drawRef.current();
  }, [step, variants, playResult]);

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    let gone = false;
    let cleanup = () => {};

    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      if (gone) return;

      const css = getComputedStyle(document.documentElement);
      const bgHex = css.getPropertyValue("--bg-2").trim() || "#1d2228";
      const bgColor = new THREE.Color(bgHex);

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setScissorTest(true);
      renderer.setClearColor(bgColor, 1);
      host.innerHTML = "";
      host.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      scene.background = bgColor;
      scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 0.95));
      const key = new THREE.DirectionalLight(0xffffff, 0.95);
      key.position.set(1.2, -1.0, 1.8);
      scene.add(key);
      const fill = new THREE.DirectionalLight(0xffffff, 0.45);
      fill.position.set(-1.5, 1.2, 1.0);
      scene.add(fill);

      const group = new THREE.Group();
      scene.add(group);

      const mats = new Map<number, ThreeNS.MeshStandardMaterial>();
      const geometries: ThreeNS.BufferGeometry[] = [];
      const pickMeshes: ThreeNS.Mesh[] = [];
      materialsRef.current = mats;

      const getMat = (filamentIndex: number, fallbackHex: string) => {
        let m = mats.get(filamentIndex);
        if (!m) {
          m = new THREE.MeshStandardMaterial({
            color: new THREE.Color(fallbackHex),
            roughness: 0.55,
            metalness: 0.05,
          });
          mats.set(filamentIndex, m);
        }
        return m;
      };

      const mat4 = new THREE.Matrix4();
      for (const obj of plateObjs) {
        const cached = meshes.get(obj.id);
        if (!cached || cached.floats.length === 0) continue;
        mat4.set(...transformToMatrix4Elements(obj.transform));
        const partHex = colorForObject(view, obj);
        const partFilament = obj.filament ?? view.filaments[0]?.index ?? 1;
        for (const bucket of buildMeshColorBuckets(cached.floats, partHex, cached.colors, view, partFilament)) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.BufferAttribute(bucket.coords, 3));
          geo.applyMatrix4(mat4);
          geo.computeVertexNormals();
          geometries.push(geo);
          const mesh = new THREE.Mesh(geo, getMat(bucket.filament, bucket.hex));
          mesh.userData.filamentIndex = bucket.filament;
          group.add(mesh);
          pickMeshes.push(mesh);
        }
      }

      const [cx, cy] = bedCenter(view.bed);
      const box = new THREE.Box3().setFromObject(group);
      const target = box.isEmpty()
        ? new THREE.Vector3(cx, cy, 0)
        : box.getCenter(new THREE.Vector3());
      const size = box.isEmpty() ? new THREE.Vector3(80, 80, 80) : box.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.y, size.z, 20) * 0.65;

      const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000);
      camera.up.set(0, 0, 1);
      camera.position.set(target.x + radius * 1.4, target.y - radius * 2.1, target.z + radius * 1.3);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(target);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.update();

      const applyColors = (colorMap: Map<number, string>) => {
        for (const [idx, mat] of mats) {
          const hex = colorMap.get(idx);
          if (hex) mat.color.set(hex);
        }
      };

      const renderFrame = () => {
        const w = Math.max(host.clientWidth, 1);
        const h = Math.max(host.clientHeight, 1);
        renderer.setSize(w, h, false);
        renderer.domElement.style.width = `${w}px`;
        renderer.domElement.style.height = `${h}px`;

        if (stepRef.current === "compare") {
          const cols = 2;
          const rows = 2;
          const cellW = Math.floor(w / cols);
          const cellH = Math.floor(h / rows);
          camera.aspect = Math.max(cellW, 1) / Math.max(cellH, 1);
          camera.updateProjectionMatrix();

          const vs = variantsRef.current;
          for (let i = 0; i < 4; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const vx = col * cellW;
            // WebGL viewport origin is bottom-left.
            const vy = h - (row + 1) * cellH;
            renderer.setViewport(vx, vy, cellW, cellH);
            renderer.setScissor(vx, vy, cellW, cellH);
            const v = vs[i];
            if (v) applyColors(v.result.colors);
            renderer.render(scene, camera);
          }
        } else {
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setViewport(0, 0, w, h);
          renderer.setScissor(0, 0, w, h);
          applyColors(playResultRef.current.colors);
          renderer.render(scene, camera);
        }
      };

      drawRef.current = renderFrame;
      renderFrame();

      const onControlsChange = () => renderFrame();
      controls.addEventListener("change", onControlsChange);

      const ro = new ResizeObserver(() => renderFrame());
      ro.observe(host);

      // Click a painted area in Step 2 to select its filament in the list.
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downPos: [number, number] | null = null;
      const onDown = (e: PointerEvent) => {
        downPos = [e.clientX, e.clientY];
      };
      const onUp = (e: PointerEvent) => {
        if (stepRef.current !== "play" || !downPos) return;
        const dx = e.clientX - downPos[0];
        const dy = e.clientY - downPos[1];
        downPos = null;
        if (Math.hypot(dx, dy) > 6) return;
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(pickMeshes, false);
        const fil = hits[0]?.object?.userData?.filamentIndex;
        if (typeof fil === "number" && fil > 0) {
          setSelectedFilament(fil);
        }
      };
      renderer.domElement.addEventListener("pointerdown", onDown);
      renderer.domElement.addEventListener("pointerup", onUp);

      cleanup = () => {
        ro.disconnect();
        controls.removeEventListener("change", onControlsChange);
        renderer.domElement.removeEventListener("pointerdown", onDown);
        renderer.domElement.removeEventListener("pointerup", onUp);
        controls.dispose();
        geometries.forEach((g) => g.dispose());
        mats.forEach((m) => m.dispose());
        renderer.dispose();
      };
    })();

    return () => {
      gone = true;
      cleanup();
    };
  }, [view, activePlate, plateObjs, meshes]);

  const sortedSpoolsFor = (targetKind: string | null) => {
    const k = (targetKind ?? "").toUpperCase();
    return [...spools].sort((a, b) => {
      const am = (reagentsById.get(a.reagent_id)?.family ?? "").toUpperCase() === k ? 0 : 1;
      const bm = (reagentsById.get(b.reagent_id)?.family ?? "").toUpperCase() === k ? 0 : 1;
      return am - bm;
    });
  };

  return (
    <div className="color-preview-panel">
      <div className="color-preview-head">
        <div>
          <h3>Try colors</h3>
          <p className="color-preview-notice">{ESTIMATE_NOTICE}</p>
        </div>
        <div className="color-preview-head-actions">
          {detected && (
            <div className="color-preview-steps" role="tablist" aria-label="Color preview step">
              <button
                type="button"
                role="tab"
                aria-selected={step === "compare"}
                className={`btn small-btn ${step === "compare" ? "on" : ""}`}
                onClick={() => setStep("compare")}
              >
                Compare 4th color
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={step === "play"}
                className={`btn small-btn ${step === "play" ? "on" : ""}`}
                onClick={() => setStep("play")}
              >
                Play with colors
              </button>
            </div>
          )}
          <button type="button" className="btn small-btn" onClick={onClose}>
            Back to viewer
          </button>
        </div>
      </div>

      {step === "compare" && detected && (
        <div className="color-preview-slots">
          <span className="muted small">
            CMYK (cyan, magenta, yellow and a fourth color) slots:
          </span>
          <label className="color-preview-slot-pick">
            <span>Cyan</span>
            <select value={cyanSlot} onChange={(e) => setCyanSlot(Number(e.target.value))}>
              {baseFilaments.map((f) => (
                <option key={f.index} value={f.index}>#{f.index} {slotDisplayName(f)}</option>
              ))}
            </select>
          </label>
          <label className="color-preview-slot-pick">
            <span>Magenta</span>
            <select value={magentaSlot} onChange={(e) => setMagentaSlot(Number(e.target.value))}>
              {baseFilaments.map((f) => (
                <option key={f.index} value={f.index}>#{f.index} {slotDisplayName(f)}</option>
              ))}
            </select>
          </label>
          <label className="color-preview-slot-pick">
            <span>Yellow</span>
            <select value={yellowSlot} onChange={(e) => setYellowSlot(Number(e.target.value))}>
              {baseFilaments.map((f) => (
                <option key={f.index} value={f.index}>#{f.index} {slotDisplayName(f)}</option>
              ))}
            </select>
          </label>
          <label className="color-preview-slot-pick">
            <span>Fourth slot</span>
            <select
              value={fourthSlot}
              onChange={(e) => {
                setFourthSlot(Number(e.target.value));
                setSlotChosen(true);
              }}
            >
              {baseFilaments.map((f) => (
                <option key={f.index} value={f.index}>#{f.index} {slotDisplayName(f)}</option>
              ))}
            </select>
          </label>
          {!slotChosen && detected.needsChoice && (
            <span className="color-preview-prompt">
              This project has both black and white. Choose which slot to try out above.
            </span>
          )}
        </div>
      )}

      <div className={`color-preview-body ${step === "play" ? "play" : "compare"}`}>
        <div className="color-preview-canvas-wrap">
          <div className="color-preview-canvas" ref={canvasHostRef} />
          {step === "compare" && (
            <div className="color-preview-labels" aria-hidden="true">
              {variants.map((v) => (
                <div key={v.id} className="color-preview-label">{v.label}</div>
              ))}
            </div>
          )}
          {step === "play" && (
            <div className="color-preview-play-bar">
              <button type="button" className="btn small-btn" onClick={undo} disabled={history.length === 0}>
                Undo
              </button>
              <button type="button" className="btn small-btn" onClick={resetAll}>
                Back to the file's colors
              </button>
              <button
                type="button"
                className={`btn small-btn ${holdingCompare ? "on" : ""}`}
                onPointerDown={() => setHoldingCompare(true)}
                onPointerUp={() => setHoldingCompare(false)}
                onPointerLeave={() => setHoldingCompare(false)}
                onPointerCancel={() => setHoldingCompare(false)}
              >
                {holdingCompare ? "Showing original" : "Compare (hold)"}
              </button>
            </div>
          )}
        </div>

        {step === "play" && (
          <div className="color-preview-controls" aria-label="Filament colors">
            {visibleFilaments.map((f) => {
              const currentHex = playResult.colors.get(f.index) ?? f.color;
              const isSelected = selectedFilament === f.index;
              const note = playResult.notes.get(f.index);
              if (!isMix(f)) {
                const candidateSpools = sortedSpoolsFor(f.kind);
                return (
                  <div
                    key={f.index}
                    className={`color-preview-row ${isSelected ? "selected" : ""}`}
                    onClick={() => setSelectedFilament(f.index)}
                  >
                    <div className="color-preview-row-head">
                      <span className="project-viewer-swatch" style={{ backgroundColor: currentHex }} />
                      <strong>#{f.index}</strong>
                      <span>{slotDisplayName(f)}</span>
                      <span className="muted small">{currentHex}</span>
                    </div>
                    <div className="color-preview-row-inputs">
                      <input
                        type="color"
                        aria-label={`Color for filament ${f.index}`}
                        value={normalizeHex(currentHex)}
                        onChange={(e) => setBaseColor(f.index, e.target.value)}
                      />
                      {candidateSpools.length > 0 && (
                        <select
                          aria-label={`Pick a spool for filament ${f.index}`}
                          defaultValue=""
                          onChange={(e) => {
                            const sp = candidateSpools.find((s) => s.id === e.target.value);
                            if (sp?.hex) setBaseColor(f.index, sp.hex);
                          }}
                        >
                          <option value="">Use a spool…</option>
                          {candidateSpools.map((s) => {
                            const fm = reagentsById.get(s.reagent_id);
                            return (
                              <option key={s.id} value={s.id}>
                                {fm?.family ?? ""} {fm?.name ?? s.reagent_id} — {s.color}
                              </option>
                            );
                          })}
                        </select>
                      )}
                    </div>
                  </div>
                );
              }

              const comps = changes.mixes?.[f.index]?.filaments ?? f.filaments ?? [];
              const { shares } = normalizeShares(
                changes.mixes?.[f.index]?.shares ?? f.shares,
                comps.length,
              );
              return (
                <div
                  key={f.index}
                  className={`color-preview-row mix ${isSelected ? "selected" : ""}`}
                  onClick={() => setSelectedFilament(f.index)}
                >
                  <div className="color-preview-row-head">
                    <span className="project-viewer-swatch" style={{ backgroundColor: currentHex }} />
                    <strong>#{f.index}</strong>
                    <span>{slotDisplayName(f)}</span>
                    <span className="muted small">{currentHex}</span>
                  </div>
                  {note && <div className="muted small">{note}</div>}
                  <div className="color-preview-mix-parts">
                    {comps.map((c, idx) => {
                      const pct = Math.round((shares[idx] ?? 0) * 100);
                      return (
                        <div key={idx} className="color-preview-mix-part">
                          <select
                            aria-label={`Mix ${f.index} filament ${idx + 1}`}
                            value={c}
                            onChange={(e) => {
                              const next = [...comps];
                              next[idx] = Number(e.target.value);
                              setMixComponents(f.index, next);
                            }}
                          >
                            {baseFilaments.map((bf) => (
                              <option key={bf.index} value={bf.index}>
                                #{bf.index} {slotDisplayName(bf)}
                              </option>
                            ))}
                          </select>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={pct}
                            aria-label={`Mix ${f.index} part ${idx + 1} share`}
                            onChange={(e) => setMixShare(f.index, idx, Number(e.target.value), comps)}
                          />
                          <span className="color-preview-pct">{pct}%</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
