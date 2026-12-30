import { useEffect, useMemo, useRef, useState } from "react";
import type { RangeSource } from "../gcodeView/zip";
import { openSliced, type SlicedFileView, type SlicedPlate } from "../gcodeView/sliced";
import { FEATURES, parseStream, type ParsedGcode } from "../gcodeView/parser";
import { build, FEATURE_COLORS, FEATURE_LABELS, slotColor, type Built } from "../gcodeView/scene";
import { duration } from "../pages/Monitor";
import CloseX, { overlayClass } from "./CloseX";

const errText = (e: unknown) => String(e).replace(/^\w*Error: /, "");
const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const TRAVEL = FEATURES.indexOf("travel");

/** Where the file comes from: a kept file in the Vault, or one picked on this device. */
export interface GcodeSource {
  name: string;
  title: string;
  open: () => Promise<RangeSource>;
}

type ColorBy = "feature" | "filament";

/**
 * A sliced print, layer by layer: pick a plate (with the slicer's picture,
 * time and grams), then turn it around in 3D, colored by what each line is
 * (wall, infill, support…) or by the filament slot that prints it. The layer
 * slider shows the print up to a layer; the move slider plays a layer out
 * line by line. Works on a phone from the Hub: the file is read in pieces,
 * only the plate shown.
 */
export default function GcodeViewer(props: { source: GcodeSource; plate?: number; onClose: () => void }) {
  const [full, setFull] = useState(false);
  const [view, setView] = useState<SlicedFileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plate, setPlate] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ stage: string; pct: number } | null>(null);
  const [parsed, setParsed] = useState<ParsedGcode | null>(null);
  const [colorBy, setColorBy] = useState<ColorBy>("feature");
  const [travel, setTravel] = useState(false);
  const [only, setOnly] = useState(false);
  const [hidden, setHidden] = useState<Set<number>>(() => new Set());
  const [layer, setLayer] = useState(0);
  const [move, setMove] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [legendOpen, setLegendOpen] = useState(() => typeof window === "undefined" || window.innerWidth > 600);
  const legendTouched = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(min-width: 601px)");
    const onChange = () => {
      if (!legendTouched.current) setLegendOpen(mq.matches);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Open the file: its plates, pictures and stats.
  useEffect(() => {
    let gone = false;
    let opened: SlicedFileView | null = null;
    setProgress({ stage: "Opening the file…", pct: 0 });
    props.source
      .open()
      .then((src) => openSliced(src, props.source.name))
      .then((v) => {
        opened = v;
        if (gone) return v.close();
        setView(v);
        setProgress(null);
        const want = v.plates.find((p) => p.index === props.plate) ?? (v.plates.length === 1 ? v.plates[0] : undefined);
        if (want) setPlate(want.index);
      })
      .catch((e) => !gone && (setError(errText(e)), setProgress(null)));
    return () => {
      gone = true;
      opened?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.source]);

  // Read and parse the chosen plate.
  useEffect(() => {
    if (!view || plate === null) return;
    const ctl = new AbortController();
    setParsed(null);
    setError(null);
    setPlaying(false);
    const p = view.plates.find((x) => x.index === plate);
    const label = view.plates.length > 1 ? `plate ${plate}` : "the print";
    setProgress({ stage: `Reading ${label}…`, pct: 0 });
    view
      .open(plate, { signal: ctl.signal, onRead: (done, total) => setProgress({ stage: `Reading ${label}…`, pct: total ? done / total : 0 }) })
      .then((text) => parseStream(text, { travel: true, signal: ctl.signal }))
      .then((g) => {
        if (ctl.signal.aborted) return;
        if (!g.layers.length) throw new Error("No printing moves were found in this G-code.");
        setParsed(g);
        setColorBy((p?.filaments.length ?? 0) > 1 || g.toolCount > 1 ? "filament" : "feature");
        setLayer(g.layers.length - 1);
        setProgress(null);
      })
      .catch((e) => {
        if (ctl.signal.aborted) return;
        setError(errText(e));
        setProgress(null);
      });
    return () => ctl.abort();
  }, [view, plate]);

  const colors = useMemo(() => {
    const c = [...(view?.colors ?? [])];
    // The plate's own list says which slot has which color, when the settings don't.
    for (const f of view?.plates.find((p) => p.index === plate)?.filaments ?? []) if (!c[f.id - 1] && f.color) c[f.id - 1] = f.color;
    if (!c.some(Boolean) && parsed?.colors) return parsed.colors;
    return c;
  }, [view, plate, parsed]);
  const built = useMemo<Built | null>(() => (parsed ? build(parsed, colors, hidden) : null), [parsed, colors, hidden]);

  const layerCount = parsed?.layers.length ?? 0;
  const L = Math.min(layer, Math.max(layerCount - 1, 0));
  const movesHere = built ? (built.layerStart[L + 1] - built.layerStart[L]) / 2 : 0;
  const layerRef = useRef(L);
  layerRef.current = L;
  const moveRef = useRef(move);
  moveRef.current = move;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const colorByRef = useRef(colorBy);
  colorByRef.current = colorBy;
  const drawRef = useRef<DrawState>({ layer: L, move, only, travel });
  drawRef.current = { layer: L, move, only, travel };
  // A layer picked by hand shows in full; while playing it starts empty.
  useEffect(() => setMove(playingRef.current ? 0 : movesHere), [L, movesHere]);

  // ---- the 3D view ----
  const stage = useRef<HTMLDivElement>(null);
  const three = useRef<{ apply: (s: DrawState) => void; recolor: (by: ColorBy) => void; home: () => void } | null>(null);
  const camKeep = useRef<{ pos: number[]; target: number[] } | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);

  useEffect(() => {
    if (!built || !parsed || !stage.current) return;
    const el = stage.current;
    let stop = () => {};
    let gone = false;
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      if (gone) return;
      const css = getComputedStyle(document.documentElement);
      const cssColor = (name: string, fallback: string) => new THREE.Color((css.getPropertyValue(name).trim() || fallback) as string);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color("#1d1b24");
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(built.positions, 3));
      const featureAttr = new THREE.BufferAttribute(built.byFeature, 3, true);
      const filamentAttr = new THREE.BufferAttribute(built.byFilament, 3, true);
      geo.setAttribute("color", featureAttr);
      const mat = new THREE.LineBasicMaterial({ vertexColors: true });
      const lines = new THREE.LineSegments(geo, mat);
      lines.frustumCulled = false;
      scene.add(lines);

      const tgeo = new THREE.BufferGeometry();
      tgeo.setAttribute("position", new THREE.BufferAttribute(built.travel, 3));
      const tmat = new THREE.LineBasicMaterial({ color: FEATURE_COLORS.travel, transparent: true, opacity: 0.55 });
      const travelLines = new THREE.LineSegments(tgeo, tmat);
      travelLines.frustumCulled = false;
      scene.add(travelLines);

      // The bed: the printer's outline when the file says, else around the print.
      const { min, max } = parsed.bounds;
      const bedPts = view?.bed ?? [
        [Math.min(0, min[0] - 10), Math.min(0, min[1] - 10)],
        [max[0] + 10, Math.min(0, min[1] - 10)],
        [max[0] + 10, max[1] + 10],
        [Math.min(0, min[0] - 10), max[1] + 10],
      ];
      const bx = bedPts.map((p) => p[0]);
      const by = bedPts.map((p) => p[1]);
      const bed = { x0: Math.min(...bx), x1: Math.max(...bx), y0: Math.min(...by), y1: Math.max(...by) };
      const shape = new THREE.Shape(bedPts.map(([x, y]) => new THREE.Vector2(x, y)));
      const plateMesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: "#2c2935", side: THREE.DoubleSide }));
      plateMesh.position.z = -0.05;
      scene.add(plateMesh);
      const gridPts: number[] = [];
      for (let x = Math.ceil(bed.x0 / 10) * 10; x <= bed.x1; x += 10) gridPts.push(x, bed.y0, 0, x, bed.y1, 0);
      for (let y = Math.ceil(bed.y0 / 10) * 10; y <= bed.y1; y += 10) gridPts.push(bed.x0, y, 0, bed.x1, y, 0);
      const gridGeo = new THREE.BufferGeometry();
      gridGeo.setAttribute("position", new THREE.Float32BufferAttribute(gridPts, 3));
      const grid = new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: "#3a3646" }));
      scene.add(grid);
      const edgeGeo = new THREE.BufferGeometry().setFromPoints([...bedPts, bedPts[0]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
      const edge = new THREE.Line(edgeGeo, new THREE.LineBasicMaterial({ color: cssColor("--accent", "#8b6fe0") }));
      scene.add(edge);

      // Where the nozzle is at the end of what's shown.
      const nozzle = new THREE.Mesh(new THREE.ConeGeometry(1.2, 4, 16), new THREE.MeshBasicMaterial({ color: "#ffffff" }));
      nozzle.rotation.x = -Math.PI / 2;
      nozzle.geometry.translate(0, -2, 0);
      scene.add(nozzle);

      const w = el.clientWidth || 600;
      const h = el.clientHeight || 400;
      const span = Math.max(bed.x1 - bed.x0, bed.y1 - bed.y0, max[2], 50);
      const camera = new THREE.PerspectiveCamera(35, w / h, span / 500, span * 30);
      camera.up.set(0, 0, 1);
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(w, h);
      el.appendChild(renderer.domElement);
      const controls = new OrbitControls(camera, renderer.domElement);
      const center = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2] / 3);
      const home = () => {
        const size = Math.max(max[0] - min[0], max[1] - min[1], max[2], 20);
        camera.position.set(center.x + size * 0.9, center.y - size * 1.6, center.z + size * 1.2);
        controls.target.copy(center);
        controls.update();
      };
      if (camKeep.current) {
        camera.position.fromArray(camKeep.current.pos);
        controls.target.fromArray(camKeep.current.target);
        controls.update();
      } else home();

      let queued = 0;
      const render = () => {
        if (queued) return;
        queued = requestAnimationFrame(() => {
          queued = 0;
          renderer.render(scene, camera);
          camKeep.current = { pos: camera.position.toArray(), target: controls.target.toArray() };
        });
      };
      controls.addEventListener("change", render);

      const apply = (s: DrawState) => {
        const ls = built.layerStart;
        const top = Math.min(s.layer, ls.length - 2);
        const start = s.only ? ls[top] : 0;
        const end = Math.min(ls[top + 1], ls[top] + s.move * 2);
        geo.setDrawRange(start, Math.max(0, end - start));
        const ts = built.travelStart;
        travelLines.visible = s.travel;
        tgeo.setDrawRange(s.only ? ts[top] : 0, Math.max(0, ts[top + 1] - (s.only ? ts[top] : 0)));
        if (end > start) {
          const p = built.positions;
          nozzle.position.set(p[(end - 1) * 3], p[(end - 1) * 3 + 1], p[(end - 1) * 3 + 2]);
          nozzle.visible = true;
        } else nozzle.visible = false;
        render();
      };
      const recolor = (by: ColorBy) => {
        geo.setAttribute("color", by === "filament" ? filamentAttr : featureAttr);
        render();
      };
      three.current = { apply, recolor, home: () => (home(), render()) };
      setViewError(null);
      // Draw with what the page holds now.
      geo.setAttribute("color", colorByRef.current === "filament" ? filamentAttr : featureAttr);
      apply(drawRef.current);

      const ro = new ResizeObserver(() => {
        const W = el.clientWidth;
        const H = el.clientHeight;
        if (!W || !H) return;
        camera.aspect = W / H;
        camera.updateProjectionMatrix();
        renderer.setSize(W, H);
        render();
      });
      ro.observe(el);
      stop = () => {
        cancelAnimationFrame(queued);
        ro.disconnect();
        controls.dispose();
        for (const g of [geo, tgeo, gridGeo, edgeGeo, plateMesh.geometry, nozzle.geometry]) g.dispose();
        for (const m of [mat, tmat]) m.dispose();
        renderer.dispose();
        renderer.domElement.remove();
        three.current = null;
      };
    })().catch((e) => !gone && setViewError(`The 3D view couldn't start: ${errText(e)}`));
    return () => {
      gone = true;
      stop();
    };
  }, [built, parsed, view]);

  // Keep the drawing in step with the controls.
  useEffect(() => {
    three.current?.apply(drawRef.current);
  }, [L, move, only, travel, built]);
  useEffect(() => {
    three.current?.recolor(colorBy);
  }, [colorBy]);

  // Play: a layer's lines drawn in about four seconds, then the next layer.
  useEffect(() => {
    if (!playing || !built) return;
    let raf = 0;
    let at = performance.now();
    const step = (now: number) => {
      const dt = now - at;
      at = now;
      const l = layerRef.current;
      const here = (built.layerStart[l + 1] - built.layerStart[l]) / 2;
      const next = moveRef.current + Math.max(1, Math.round((here / 4000) * dt));
      if (next < here) setMove(next);
      else if (l >= layerCount - 1) {
        setMove(here);
        setPlaying(false);
        return;
      } else setLayer(l + 1);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, built, layerCount]);

  // Arrow keys: up/down a layer, left/right a line.
  useEffect(() => {
    if (!parsed) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // A focused slider or field handles its own keys.
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowUp" || e.key === "PageUp") setLayer((l) => Math.min(layerCount - 1, l + (e.key === "PageUp" ? 10 : 1)));
      else if (e.key === "ArrowDown" || e.key === "PageDown") setLayer((l) => Math.max(0, l - (e.key === "PageDown" ? 10 : 1)));
      else if (e.key === "ArrowRight") setMove((m) => Math.min(movesHere, m + (e.shiftKey ? 20 : 1)));
      else if (e.key === "ArrowLeft") setMove((m) => Math.max(0, m - (e.shiftKey ? 20 : 1)));
      else if (e.key === "Home") setLayer(0);
      else if (e.key === "End") setLayer(layerCount - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [parsed, layerCount, movesHere]);

  const plateInfo = view?.plates.find((p) => p.index === plate);
  const pickPlates = view && plate === null && view.plates.length > 1;
  const layerZ = parsed?.layers[L]?.z ?? 0;
  const layerH = parsed?.layers[L]?.height ?? 0;
  const toggle = (f: number) =>
    setHidden((h) => {
      const n = new Set(h);
      if (n.has(f)) n.delete(f);
      else n.add(f);
      return n;
    });

  return (
    <div className={overlayClass(full)} onClick={props.onClose}>
      <div className="modal gcode-viewer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Preview of ${props.source.name}`}>
        <CloseX full={full} onFull={setFull} />
        <div className="gcode-head">
          <div className="gcode-title">
            <h2>{props.source.title}</h2>
            <span className="muted small vault-path">
              {props.source.name}
              {plateInfo && view && view.plates.length > 1 ? ` · plate ${plateInfo.index}` : ""}
            </span>
          </div>
          {parsed && (
            <div className="gcode-tools">
              {view && view.plates.length > 1 && (
                <button className="btn small-btn" onClick={() => (setPlate(null), setParsed(null))}>
                  Plates
                </button>
              )}
              <div className="seg" role="group" aria-label="Color by">
                <button className={`btn small-btn ${colorBy === "feature" ? "on" : ""}`} aria-pressed={colorBy === "feature"} onClick={() => setColorBy("feature")}>
                  Line type
                </button>
                <button className={`btn small-btn ${colorBy === "filament" ? "on" : ""}`} aria-pressed={colorBy === "filament"} onClick={() => setColorBy("filament")}>
                  Filament
                </button>
              </div>
              <button className={`btn small-btn ${travel ? "on" : ""}`} aria-pressed={travel} onClick={() => setTravel(!travel)} title="Moves without printing">
                Travel
              </button>
              <button className={`btn small-btn ${only ? "on" : ""}`} aria-pressed={only} onClick={() => setOnly(!only)} title="Only the layer you're on">
                One layer
              </button>
              <button className="btn small-btn" onClick={() => three.current?.home()}>
                Reset view
              </button>
            </div>
          )}
        </div>

        {pickPlates && <PlatePicker view={view} colors={colors} onPick={setPlate} />}

        {!pickPlates && (
          <div className="gcode-body">
            <div className="gcode-stage" ref={stage}>
              {progress && (
                <div className="gcode-msg">
                  <div>{progress.stage}</div>
                  <div className="gcode-bar">
                    <span style={{ width: `${Math.round(progress.pct * 100)}%` }} />
                  </div>
                  {plateInfo && <div className="muted small">{mb(plateInfo.size)} of G-code</div>}
                </div>
              )}
              {(error || viewError) && <div className="gcode-msg notice error">{error || viewError}</div>}
              {parsed && built && (
                <div className={`gcode-legend ${legendOpen ? "open" : ""}`}>
                  <button className="linkish small" onClick={() => { legendTouched.current = true; setLegendOpen(!legendOpen); }} aria-expanded={legendOpen}>
                    {legendOpen ? "Hide key" : "Key"}
                  </button>
                  {legendOpen && colorBy === "feature" && (
                    <ul>
                      {FEATURES.map((f, i) => ({ f, i, n: built.featureCount[i] }))
                        .filter((x) => x.n > 0 && x.i !== TRAVEL)
                        .map(({ f, i }) => (
                          <li key={f}>
                            <label>
                              <input type="checkbox" checked={!hidden.has(i)} onChange={() => toggle(i)} />
                              <span className="live-swatch" style={{ background: FEATURE_COLORS[f] }} /> {FEATURE_LABELS[f] ?? f}
                            </label>
                          </li>
                        ))}
                    </ul>
                  )}
                  {legendOpen && colorBy === "filament" && (
                    <ul>
                      {built.slotCount.map((n, s) => ({ n, s })).filter((x) => x.n > 0).map(({ s }) => {
                        const f = plateInfo?.filaments.find((x) => x.id === s + 1);
                        return (
                          <li key={s}>
                            <span className="live-swatch" style={{ background: slotColor(colors, s) }} /> Slot {s + 1}
                            {f?.material ? ` · ${f.material}` : ""}
                            {f?.grams ? ` · ${f.grams.toFixed(1)} g` : ""}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
            {parsed && built && (
              <div className="gcode-layer">
                <button className="btn small-btn" onClick={() => setLayer(Math.min(layerCount - 1, L + 1))} aria-label="Up a layer">▲</button>
                <input
                  type="range"
                  className="gcode-layer-range"
                  min={0}
                  max={layerCount - 1}
                  value={L}
                  onChange={(e) => (setPlaying(false), setLayer(Number(e.target.value)))}
                  aria-label="Layer"
                />
                <button className="btn small-btn" onClick={() => setLayer(Math.max(0, L - 1))} aria-label="Down a layer">▼</button>
                <div className="gcode-layer-num">
                  <b>{L + 1}</b>
                  <span className="muted small">/ {layerCount}</span>
                  <span className="small">{layerZ.toFixed(2)} mm</span>
                </div>
              </div>
            )}
          </div>
        )}

        {parsed && built && !pickPlates && (
          <div className="gcode-moves">
            <button className="btn small-btn" onClick={() => (move >= movesHere && L >= layerCount - 1 ? (setLayer(0), setMove(0), setPlaying(true)) : setPlaying(!playing))} aria-label={playing ? "Pause" : "Play"}>
              {playing ? "❚❚" : "▶"}
            </button>
            <input type="range" min={0} max={movesHere} value={Math.min(move, movesHere)} onChange={(e) => (setPlaying(false), setMove(Number(e.target.value)))} aria-label="Lines in this layer" />
            <span className="muted small gcode-moves-n">
              {Math.min(move, movesHere).toLocaleString()} / {movesHere.toLocaleString()} lines
            </span>
          </div>
        )}

        {parsed && built && !pickPlates && (
          <div className="muted small gcode-foot">
            {[
              plateInfo?.time_s ? duration(plateInfo.time_s) : "",
              plateInfo?.grams ? `${plateInfo.grams.toFixed(1)} g` : "",
              `${layerCount} layers`,
              layerH ? `this layer ${layerH.toFixed(2)} mm thick` : "",
              view?.printer ?? "",
            ]
              .filter(Boolean)
              .join(" · ")}
            <span className="gcode-hint"> · drag to turn, scroll or pinch to zoom, right-drag to move, arrow keys step layers and lines</span>
            {parsed.warnings.length > 0 && <div>{parsed.warnings.slice(0, 3).join(" ")}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

type DrawState = { layer: number; move: number; only: boolean; travel: boolean };

/** The plates of a sliced project, each with its picture, time, grams and filaments. */
function PlatePicker(props: { view: SlicedFileView; colors: string[]; onPick: (n: number) => void }) {
  return (
    <div className="gcode-plates">
      <p className="muted small">This file has {props.view.plates.length} plates. Pick one to preview.</p>
      <div className="gcode-plate-grid">
        {props.view.plates.map((p) => (
          <PlateCard key={p.index} p={p} colors={props.colors} onPick={() => props.onPick(p.index)} />
        ))}
      </div>
    </div>
  );
}

function PlateCard(props: { p: SlicedPlate; colors: string[]; onPick: () => void }) {
  const { p } = props;
  return (
    <button className="gcode-plate" onClick={props.onPick}>
      {p.picture ? <img src={p.picture} alt="" /> : <span className="gcode-plate-noimg">Plate {p.index}</span>}
      <b>Plate {p.index}</b>
      <span className="muted small">{[p.time_s ? duration(p.time_s) : "", p.grams ? `${p.grams.toFixed(1)} g` : "", mb(p.size)].filter(Boolean).join(" · ")}</span>
      {p.filaments.length > 0 && (
        <span className="gcode-plate-fils">
          {p.filaments.map((f) => (
            <span key={f.id} className="small" title={`Slot ${f.id}`}>
              <span className="live-swatch" style={{ background: f.color || slotColor(props.colors, f.id - 1) }} /> {f.material}
              {f.grams ? ` ${f.grams.toFixed(1)} g` : ""}
            </span>
          ))}
        </span>
      )}
      {p.objects.length > 0 && <span className="muted small gcode-plate-objs">{p.objects.slice(0, 4).join(", ")}{p.objects.length > 4 ? ` +${p.objects.length - 4}` : ""}</span>}
    </button>
  );
}
