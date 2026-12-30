import { useEffect, useMemo, useRef, useState } from "react";
import type * as ThreeNS from "three";
import { api } from "../api";
import {
  commitDragUndo,
  comparisonVariants,
  detectCmykSlots,
  normalizeHex,
  normalizeShares,
  previewColors,
  rebalanceMixShares,
  type PreviewChanges,
} from "../mixing/preview";
import {
  bedCenter,
  buildMeshColorBuckets,
  colorForObject,
  plateObjects,
  transformToMatrix4Elements,
  usedFilamentsWithMixes,
} from "../projectView";
import { spoolColor } from "../spools";
import { addColorLight } from "../viewerLight";
import { HELP_LINK_TARGETS } from "../helpTargets";
import PageHelpLink from "./PageHelpLink";
import type { ProjectView, ProjectViewFilament, Reagent, SpoolRecord, StashFilament, StoredRecord } from "../types";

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

interface ResolvedSpool {
  spool: SpoolRecord;
  hex: string;
  extraColors: number;
}

function formatSpoolOption(item: ResolvedSpool, fm: Reagent | undefined): string {
  const s = item.spool;
  const mat = [fm?.family, fm?.name].filter(Boolean).join(" ").trim() || s.reagent_id;
  const color = s.color?.trim();
  const base = color ? `${mat}, ${color}` : mat;
  if (item.extraColors > 0) {
    return `${base} (+${item.extraColors} more ${item.extraColors === 1 ? "color" : "colors"})`;
  }
  return base;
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
  /** Goes up when a plate's meshes have been read: `meshes` itself stays the same object. */
  loaded: number;
  onClose: () => void;
}) {
  const { view, activePlate, meshes, loaded, onClose } = props;
  const detected = useMemo(() => detectCmykSlots(view), [view]);
  const [step, setStep] = useState<"compare" | "play">(() => (detected ? "compare" : "play"));

  // Step 1: pick the fourth color slot to compare (Cyan, Magenta, Yellow are excluded).
  const [fourthSlot, setFourthSlot] = useState<number>(detected?.fourth ?? 4);
  const [slotChosen, setSlotChosen] = useState<boolean>(!(detected?.needsChoice ?? false));

  // Step 2: live color edits + undo history (one drag = one undo entry).
  const [changes, setChanges] = useState<PreviewChanges>({});
  const [history, setHistory] = useState<PreviewChanges[]>([]);
  const [holdingCompare, setHoldingCompare] = useState(false);
  const [selectedFilament, setSelectedFilament] = useState<number | null>(null);

  const changesRef = useRef<PreviewChanges>(changes);
  changesRef.current = changes;
  const dragStartRef = useRef<PreviewChanges | null>(null);
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  // Optional read-only list of user spools for the "Pick a spool" dropdown.
  const [spools, setSpools] = useState<ResolvedSpool[]>([]);
  const [reagentsById, setReagentsById] = useState<Map<string, Reagent>>(new Map());

  useEffect(() => {
    if (step !== "play") return;
    let gone = false;
    Promise.all([
      api.listRecords<SpoolRecord>("spool").then((r) => r.records.map((x) => x.record)).catch(() => [] as SpoolRecord[]),
      api.listRecords<StashFilament>("stash_filament").then((r) => r.records).catch(() => [] as StoredRecord<StashFilament>[]),
      api.reagents().then((r) => r.reagents.map((x) => x.reagent)).catch(() => [] as Reagent[]),
    ]).then(([sp, st, fl]) => {
      if (gone) return;
      // Leave out emptied spools and spools without a color.
      const resolved: ResolvedSpool[] = [];
      for (const s of sp) {
        if (s.emptied) continue;
        const sc = spoolColor(st, s);
        const hex = sc.hex?.trim() || sc.hexes?.[0]?.trim() || "";
        if (!hex) continue;
        const extraColors = Math.max(0, (sc.hexes?.length ?? 0) - 1);
        resolved.push({ spool: s, hex, extraColors });
      }
      setSpools(resolved);
      const map = new Map<string, Reagent>();
      for (const f of fl) map.set(f.id, f);
      setReagentsById(map);
    });
    return () => {
      gone = true;
    };
  }, [step]);

  const baseFilaments = useMemo(() => view.filaments.filter((f) => !isMix(f)), [view.filaments]);

  const fourthCandidates = useMemo(() => {
    if (!detected) return [];
    const cmy = new Set([detected.cyan, detected.magenta, detected.yellow]);
    return baseFilaments.filter((f) => !cmy.has(f.index));
  }, [baseFilaments, detected]);

  useEffect(() => {
    if (!detected || fourthCandidates.length === 0) return;
    if (!fourthCandidates.some((f) => f.index === fourthSlot)) {
      setFourthSlot(fourthCandidates[0].index);
    }
  }, [detected, fourthCandidates, fourthSlot]);

  const plateObjs = useMemo(() => plateObjects(view, activePlate), [view, activePlate]);
  const usedFilamentIndexes = useMemo(
    () => usedFilamentsWithMixes(view, activePlate),
    [view, activePlate],
  );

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

  // Instant discrete change (dropdown, add/remove filament, reset).
  const pushChanges = (next: PreviewChanges) => {
    const res = commitDragUndo(history, changesRef.current, next);
    if (res.pushed) setHistory(res.history);
    setChanges(next);
  };

  // Dragging helpers: live updates during drag, one Undo entry on release.
  const beginDrag = () => {
    if (dragStartRef.current === null) {
      dragStartRef.current = changesRef.current;
    }
  };

  const endDrag = () => {
    const before = dragStartRef.current;
    if (before === null) return;
    dragStartRef.current = null;
    setHistory((prev) => commitDragUndo(prev, before, changesRef.current).history);
  };

  const setBaseColorLive = (index: number, hex: string) => {
    if (dragStartRef.current === null) {
      dragStartRef.current = changesRef.current;
    }
    const curr = changesRef.current;
    const next: PreviewChanges = {
      ...curr,
      colors: { ...(curr.colors ?? {}), [index]: normalizeHex(hex) },
    };
    changesRef.current = next;
    setChanges(next);
  };

  const setBaseColorCommit = (index: number, hex: string) => {
    pushChanges({
      ...changesRef.current,
      colors: { ...(changesRef.current.colors ?? {}), [index]: normalizeHex(hex) },
    });
  };

  const setMixComponents = (mixIndex: number, comps: number[], rawShares?: number[]) => {
    const existing = changesRef.current.mixes?.[mixIndex];
    const fileMix = view.filaments.find((f) => f.index === mixIndex);
    const { shares } = normalizeShares(rawShares ?? existing?.shares ?? fileMix?.shares, comps.length);
    pushChanges({
      ...changesRef.current,
      mixes: { ...(changesRef.current.mixes ?? {}), [mixIndex]: { filaments: comps, shares } },
    });
  };

  const setMixShareLive = (mixIndex: number, partIdx: number, pctValue: number, comps: number[]) => {
    if (dragStartRef.current === null) {
      dragStartRef.current = changesRef.current;
    }
    const curr = changesRef.current;
    const currentShares = curr.mixes?.[mixIndex]?.shares
      ?? view.filaments.find((f) => f.index === mixIndex)?.shares;
    const nextShares = rebalanceMixShares(currentShares, partIdx, pctValue, comps.length);
    const next: PreviewChanges = {
      ...curr,
      mixes: { ...(curr.mixes ?? {}), [mixIndex]: { filaments: comps, shares: nextShares } },
    };
    changesRef.current = next;
    setChanges(next);
  };

  const undo = () => {
    dragStartRef.current = null;
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    changesRef.current = prev;
    setChanges(prev);
  };

  const resetAll = () => {
    dragStartRef.current = null;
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
      const bgHex = css.getPropertyValue("--panel-2").trim() || "#1d2228";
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
            roughness: 0.9,
            metalness: 0,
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
      addColorLight(THREE, scene, camera);
      camera.position.set(target.x + radius * 1.4, target.y - radius * 2.1, target.z + radius * 1.3);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(target);
      // No continuous animation loop, so damping would jump instead of gliding.
      controls.enableDamping = false;
      controls.update();

      const applyColors = (colorMap: Map<number, string>) => {
        for (const [idx, mat] of mats) {
          const hex = colorMap.get(idx);
          if (hex) mat.color.set(hex);
        }
      };

      let viewW = 1;
      let viewH = 1;
      const resize = () => {
        viewW = Math.max(host.clientWidth, 1);
        viewH = Math.max(host.clientHeight, 1);
        renderer.setSize(viewW, viewH, false);
        renderer.domElement.style.width = `${viewW}px`;
        renderer.domElement.style.height = `${viewH}px`;
      };

      const renderFrame = () => {
        if (stepRef.current === "compare") {
          const cols = 2;
          const rows = 2;
          const cellW = Math.floor(viewW / cols);
          const cellH = Math.floor(viewH / rows);
          camera.aspect = Math.max(cellW, 1) / Math.max(cellH, 1);
          camera.updateProjectionMatrix();

          const vs = variantsRef.current;
          for (let i = 0; i < 4; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const vx = col * cellW;
            // WebGL viewport origin is bottom-left.
            const vy = viewH - (row + 1) * cellH;
            renderer.setViewport(vx, vy, cellW, cellH);
            renderer.setScissor(vx, vy, cellW, cellH);
            const v = vs[i];
            if (v) applyColors(v.result.colors);
            renderer.render(scene, camera);
          }
        } else {
          camera.aspect = viewW / viewH;
          camera.updateProjectionMatrix();
          renderer.setViewport(0, 0, viewW, viewH);
          renderer.setScissor(0, 0, viewW, viewH);
          applyColors(playResultRef.current.colors);
          renderer.render(scene, camera);
        }
      };

      drawRef.current = renderFrame;
      resize();
      renderFrame();

      const onControlsChange = () => renderFrame();
      controls.addEventListener("change", onControlsChange);

      const ro = new ResizeObserver(() => {
        resize();
        renderFrame();
      });
      ro.observe(host);

      // Click a painted area in Step 2 to select its filament in the list and scroll it into view.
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
          rowRefs.current.get(fil)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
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
  }, [view, activePlate, plateObjs, meshes, loaded]);

  const sortedSpoolsFor = (targetKind: string | null) => {
    const k = (targetKind ?? "").toUpperCase();
    return [...spools].sort((a, b) => {
      const am = (reagentsById.get(a.spool.reagent_id)?.family ?? "").toUpperCase() === k ? 0 : 1;
      const bm = (reagentsById.get(b.spool.reagent_id)?.family ?? "").toUpperCase() === k ? 0 : 1;
      return am - bm;
    });
  };

  return (
    <div className="color-preview-panel">
      <div className="color-preview-head">
        <div>
          <h3>Try colors</h3>
          <p className="color-preview-notice">
            {ESTIMATE_NOTICE}{" "}
            <PageHelpLink
              slug={HELP_LINK_TARGETS.tryColors.slug}
              heading={HELP_LINK_TARGETS.tryColors.heading}
              label="Help"
            />
          </p>
        </div>
        <div className="color-preview-head-actions">
          {detected && (
            <div className="color-preview-steps" role="tablist" aria-label="Try colors step">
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
            CMYK (cyan, magenta, yellow and a fourth color):
          </span>
          <label className="color-preview-slot-pick">
            <span>Color to try:</span>
            <select
              value={fourthSlot}
              onChange={(e) => {
                setFourthSlot(Number(e.target.value));
                setSlotChosen(true);
              }}
            >
              {fourthCandidates.map((f) => (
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
            <div className="color-preview-labels">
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
                onKeyDown={(e) => {
                  if ((e.key === " " || e.key === "Enter") && !e.repeat) {
                    e.preventDefault();
                    setHoldingCompare(true);
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === " " || e.key === "Enter") {
                    e.preventDefault();
                    setHoldingCompare(false);
                  }
                }}
                onBlur={() => setHoldingCompare(false)}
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
                    ref={(el) => {
                      if (el) rowRefs.current.set(f.index, el);
                      else rowRefs.current.delete(f.index);
                    }}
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
                        onPointerDown={beginDrag}
                        onFocus={beginDrag}
                        onChange={(e) => setBaseColorLive(f.index, e.target.value)}
                        onBlur={endDrag}
                      />
                      {candidateSpools.length > 0 && (
                        <select
                          aria-label={`Pick a spool for filament ${f.index}`}
                          value=""
                          onChange={(e) => {
                            const sp = candidateSpools.find((s) => s.spool.id === e.target.value);
                            if (sp?.hex) setBaseColorCommit(f.index, sp.hex);
                          }}
                        >
                          <option value="">Use a spool…</option>
                          {candidateSpools.map((s) => (
                            <option key={s.spool.id} value={s.spool.id}>
                              {formatSpoolOption(s, reagentsById.get(s.spool.reagent_id))}
                            </option>
                          ))}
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
              const unusedBase = baseFilaments.filter((bf) => !comps.includes(bf.index));
              return (
                <div
                  key={f.index}
                  ref={(el) => {
                    if (el) rowRefs.current.set(f.index, el);
                    else rowRefs.current.delete(f.index);
                  }}
                  className={`color-preview-row mix ${isSelected ? "selected" : ""}`}
                  onClick={() => setSelectedFilament(f.index)}
                >
                  <div className="color-preview-row-head">
                    <span className="project-viewer-swatch" style={{ backgroundColor: currentHex }} />
                    <strong>#{f.index}</strong>
                    <span>{`Mix of ${comps.join(", ")}`}</span>
                    <span className="muted small">{currentHex}</span>
                  </div>
                  {note && <div className="muted small">{note}</div>}
                  <div className="color-preview-mix-parts">
                    {comps.map((c, idx) => {
                      const pct = Math.round((shares[idx] ?? 0) * 100);
                      const choices = baseFilaments.filter(
                        (bf) => bf.index === c || !comps.includes(bf.index),
                      );
                      return (
                        <div key={idx} className={`color-preview-mix-part ${comps.length > 2 ? "removable" : ""}`}>
                          <select
                            aria-label={`Mix ${f.index} filament ${idx + 1}`}
                            value={c}
                            onChange={(e) => {
                              const next = [...comps];
                              next[idx] = Number(e.target.value);
                              setMixComponents(f.index, next);
                            }}
                          >
                            {choices.map((bf) => (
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
                            onPointerDown={beginDrag}
                            onKeyDown={beginDrag}
                            onChange={(e) => setMixShareLive(f.index, idx, Number(e.target.value), comps)}
                            onPointerUp={endDrag}
                            onKeyUp={endDrag}
                            onBlur={endDrag}
                          />
                          <span className="color-preview-pct">{pct}%</span>
                          {comps.length > 2 && (
                            <button
                              type="button"
                              className="btn small-btn color-preview-remove"
                              aria-label={`Remove filament ${c} from mix ${f.index}`}
                              onClick={() => {
                                const nextComps = comps.filter((_, i) => i !== idx);
                                const nextShares = shares.filter((_, i) => i !== idx);
                                setMixComponents(f.index, nextComps, normalizeShares(nextShares, nextComps.length).shares);
                              }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {comps.length < 3 && unusedBase.length > 0 && (
                      <button
                        type="button"
                        className="btn small-btn color-preview-add-part"
                        onClick={() => {
                          const nextComps = [...comps, unusedBase[0].index];
                          const equalShares = Array(nextComps.length).fill(1 / nextComps.length);
                          setMixComponents(f.index, nextComps, equalShares);
                        }}
                      >
                        Add 3rd filament
                      </button>
                    )}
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
