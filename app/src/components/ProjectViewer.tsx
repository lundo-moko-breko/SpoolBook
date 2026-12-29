import { useEffect, useMemo, useRef, useState } from "react";
import type * as ThreeNS from "three";
import { api } from "../api";
import {
  bedCenter,
  colorForObject,
  decodeBase64Floats,
  plateLabel,
  plateObjects,
  slicerLabel,
  transformToMatrix4Elements,
  usedFilamentIndices,
} from "../projectView";
import type { ProjectMesh, ProjectView } from "../types";
import CloseX from "./CloseX";

type SceneHandles = {
  THREE: typeof ThreeNS;
  objectsGroup: ThreeNS.Group;
  center: [number, number];
};

/**
 * 3D project viewer for `.3mf` files (phase A): plate tabs, real-size build
 * plate outline + 10 mm grid, objects at their plate placement coloured by
 * filament, filament legend, and lazy per-plate mesh loading.
 */
export default function ProjectViewer(props: {
  /** The Vault model it's in; none with `load`. */
  id?: string;
  path: string;
  work?: boolean;
  title: string;
  /** Where the project comes from when it isn't a Vault file. */
  load?: { view: () => Promise<ProjectView>; mesh: (objectId: string) => Promise<ProjectMesh> };
  /** What the picture leaves out. */
  note?: string;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const loadRef = useRef(props.load);
  const [view, setView] = useState<ProjectView | null>(null);
  const [activePlate, setActivePlate] = useState<number>(1);
  const [loadingPlate, setLoadingPlate] = useState(false);
  const [plateTick, setPlateTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [wire, setWire] = useState(false);
  const wireRef = useRef(false);
  const reset = useRef<() => void>(() => {});
  const sceneRef = useRef<SceneHandles | null>(null);
  const meshCacheRef = useRef<Map<string, Float32Array>>(new Map());

  // Load project metadata (plates, bed, filaments, object placements).
  useEffect(() => {
    let gone = false;
    setView(null);
    setError(null);
    meshCacheRef.current.clear();
    (loadRef.current ? loadRef.current.view() : api.vaultProjectView(props.id ?? "", props.path, props.work))
      .then((v) => {
        if (gone) return;
        setView(v);
        setActivePlate(v.plates[0]?.index ?? 1);
      })
      .catch((e) => !gone && setError(String(e).replace(/^Error: /, "")));
    return () => {
      gone = true;
    };
  }, [props.id, props.path, props.work]);

  // Set up Three.js scene, camera, lights, and real-size bed once `view` loads.
  useEffect(() => {
    if (!view || !box.current) return;
    const el = box.current;
    let stop = () => {};
    let gone = false;
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      if (gone) return;

      const css = getComputedStyle(document.documentElement);
      const cssColor = (name: string, fallback: string) =>
        new THREE.Color((css.getPropertyValue(name).trim() || fallback) as string);

      const scene = new THREE.Scene();
      scene.background = cssColor("--panel-2", "#f0ebdf");

      const [cx, cy] = bedCenter(view.bed);
      const { width, depth, origin, shape } = view.bed;
      const span = Math.max(width, depth, 100);

      // Bed polygon (real shape if provided, else rectangle).
      const poly: [number, number][] =
        shape.length >= 3
          ? shape
          : [
              [origin[0], origin[1]],
              [origin[0] + width, origin[1]],
              [origin[0] + width, origin[1] + depth],
              [origin[0], origin[1] + depth],
            ];

      const bedGroup = new THREE.Group();

      // Subtle bed plate fill slightly below Z=0 to avoid z-fighting.
      const plateShape = new THREE.Shape();
      poly.forEach(([x, y], i) => {
        if (i === 0) plateShape.moveTo(x - cx, y - cy);
        else plateShape.lineTo(x - cx, y - cy);
      });
      plateShape.closePath();
      const plateGeo = new THREE.ShapeGeometry(plateShape);
      const plateMat = new THREE.MeshBasicMaterial({
        color: cssColor("--panel", "#fffdf8"),
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.72,
      });
      const plateMesh = new THREE.Mesh(plateGeo, plateMat);
      plateMesh.position.z = -0.15;
      bedGroup.add(plateMesh);

      // 10 mm grid covering the real bed dimensions (major lines every 50 mm).
      const minorPts: number[] = [];
      const majorPts: number[] = [];
      const x0 = origin[0];
      const y0 = origin[1];
      const x1 = x0 + width;
      const y1 = y0 + depth;
      const step = 10;
      const firstX = Math.ceil(x0 / step) * step;
      for (let x = firstX; x <= x1 + 0.001; x += step) {
        const dst = Math.abs(Math.round(x) % 50) === 0 ? majorPts : minorPts;
        dst.push(x - cx, y0 - cy, 0, x - cx, y1 - cy, 0);
      }
      const firstY = Math.ceil(y0 / step) * step;
      for (let y = firstY; y <= y1 + 0.001; y += step) {
        const dst = Math.abs(Math.round(y) % 50) === 0 ? majorPts : minorPts;
        dst.push(x0 - cx, y - cy, 0, x1 - cx, y - cy, 0);
      }

      const disposables: Array<{ dispose: () => void }> = [plateGeo, plateMat];

      if (minorPts.length > 0) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(minorPts, 3));
        const m = new THREE.LineBasicMaterial({ color: cssColor("--line", "#e2dccd") });
        bedGroup.add(new THREE.LineSegments(g, m));
        disposables.push(g, m);
      }
      if (majorPts.length > 0) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(majorPts, 3));
        const m = new THREE.LineBasicMaterial({
          color: cssColor("--ink-3", "#8a829c"),
          transparent: true,
          opacity: 0.45,
        });
        bedGroup.add(new THREE.LineSegments(g, m));
        disposables.push(g, m);
      }

      // Crisp bed perimeter outline.
      const outlinePts = poly.map(([x, y]) => new THREE.Vector3(x - cx, y - cy, 0.04));
      const outlineGeo = new THREE.BufferGeometry().setFromPoints(outlinePts);
      const outlineMat = new THREE.LineBasicMaterial({ color: cssColor("--ink-2", "#5b5370") });
      bedGroup.add(new THREE.LineLoop(outlineGeo, outlineMat));
      disposables.push(outlineGeo, outlineMat);

      scene.add(bedGroup);

      const objectsGroup = new THREE.Group();
      scene.add(objectsGroup);

      // Lighting: hemisphere + key + fill for clear multi-colour shading.
      scene.add(new THREE.HemisphereLight(0xffffff, 0x444466, 1.45));
      const key = new THREE.DirectionalLight(0xffffff, 1.25);
      key.position.set(span * 0.9, -span * 1.1, span * 1.8);
      scene.add(key);
      const fill = new THREE.DirectionalLight(0xffffff, 0.5);
      fill.position.set(-span * 1.1, span * 0.9, span * 0.8);
      scene.add(fill);

      const w = el.clientWidth || 640;
      const h = el.clientHeight || 420;
      const camera = new THREE.PerspectiveCamera(35, w / h, Math.max(span / 500, 0.5), span * 40);
      camera.up.set(0, 0, 1);

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(w, h);
      el.appendChild(renderer.domElement);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      const home = () => {
        camera.position.set(span * 0.72, -span * 1.22, span * 0.88);
        controls.target.set(0, 0, Math.min(span * 0.08, 20));
        controls.update();
      };
      home();
      reset.current = home;

      sceneRef.current = { THREE, objectsGroup, center: [cx, cy] };
      setPlateTick((n) => n + 1);

      let frame = 0;
      const tick = () => {
        frame = requestAnimationFrame(tick);
        controls.update();
        renderer.render(scene, camera);
      };
      tick();

      const ro = new ResizeObserver(() => {
        const W = el.clientWidth;
        const H = el.clientHeight;
        if (!W || !H) return;
        camera.aspect = W / H;
        camera.updateProjectionMatrix();
        renderer.setSize(W, H);
      });
      ro.observe(el);

      stop = () => {
        cancelAnimationFrame(frame);
        ro.disconnect();
        controls.dispose();
        while (objectsGroup.children.length > 0) {
          const child = objectsGroup.children.pop() as ThreeNS.Mesh;
          child.geometry?.dispose();
          if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
          else child.material?.dispose();
        }
        disposables.forEach((d) => d.dispose());
        renderer.dispose();
        renderer.domElement.remove();
        sceneRef.current = null;
      };
    })().catch((e) => !gone && setError(`The viewer couldn't start: ${String(e).replace(/^Error: /, "")}`));

    return () => {
      gone = true;
      stop();
    };
  }, [view]);

  // Lazily fetch meshes for objects on the active plate only.
  useEffect(() => {
    if (!view) return;
    const objs = plateObjects(view, activePlate);
    const missing = [...new Set(objs.map((o) => o.id).filter((id) => !meshCacheRef.current.has(id)))];
    if (missing.length === 0) {
      setLoadingPlate(false);
      setPlateTick((n) => n + 1);
      return;
    }
    let gone = false;
    setLoadingPlate(true);
    setError(null);
    Promise.all(
      missing.map(async (objectId) => {
        const m = await (loadRef.current ? loadRef.current.mesh(objectId) : api.vaultProjectMesh(props.id ?? "", props.path, props.work, objectId));
        return [objectId, decodeBase64Floats(m.data)] as const;
      }),
    )
      .then((loaded) => {
        if (gone) return;
        for (const [objectId, floats] of loaded) {
          meshCacheRef.current.set(objectId, floats);
        }
        setLoadingPlate(false);
        setPlateTick((n) => n + 1);
      })
      .catch((e) => {
        if (!gone) {
          setLoadingPlate(false);
          setError(String(e).replace(/^Error: /, ""));
        }
      });
    return () => {
      gone = true;
    };
  }, [view, activePlate, props.id, props.path, props.work]);

  // Populate the active plate's meshes in the Three.js scene.
  useEffect(() => {
    const handles = sceneRef.current;
    if (!view || !handles) return;
    const { THREE, objectsGroup, center } = handles;
    const [cx, cy] = center;

    while (objectsGroup.children.length > 0) {
      const child = objectsGroup.children.pop() as ThreeNS.Mesh;
      child.geometry?.dispose();
      if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
      else child.material?.dispose();
    }

    const objs = plateObjects(view, activePlate);
    const mat4 = new THREE.Matrix4();
    const shift = new THREE.Matrix4().makeTranslation(-cx, -cy, 0);

    for (const obj of objs) {
      const floats = meshCacheRef.current.get(obj.id);
      if (!floats || floats.length === 0) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(floats, 3));
      mat4.set(...transformToMatrix4Elements(obj.transform));
      geo.applyMatrix4(mat4);
      geo.applyMatrix4(shift);
      geo.computeVertexNormals();

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(colorForObject(view, obj)),
        roughness: 0.55,
        metalness: 0.05,
        wireframe: wireRef.current,
      });
      objectsGroup.add(new THREE.Mesh(geo, mat));
    }
  }, [view, activePlate, plateTick]);

  // Sync wireframe state without rebuilding geometries.
  useEffect(() => {
    wireRef.current = wire;
    const handles = sceneRef.current;
    if (!handles) return;
    for (const child of handles.objectsGroup.children) {
      const mat = (child as ThreeNS.Mesh).material as ThreeNS.MeshStandardMaterial | undefined;
      if (mat) mat.wireframe = wire;
    }
  }, [wire]);

  const activeObjs = useMemo(() => (view ? plateObjects(view, activePlate) : []), [view, activePlate]);
  const activeTris = useMemo(() => activeObjs.reduce((sum, o) => sum + o.triangles, 0), [activeObjs]);
  const usedFils = useMemo(() => (view ? usedFilamentIndices(view, activePlate) : new Set<number>()), [view, activePlate]);
  const plateCounts = useMemo(() => {
    const counts = new Map<number, number>();
    if (!view) return counts;
    for (const o of view.objects) counts.set(o.plate, (counts.get(o.plate) ?? 0) + 1);
    return counts;
  }, [view]);

  const name = props.path.split(/[\\/]/).pop() ?? props.path;
  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal model-viewer project-viewer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`3D project view of ${name}`}>
        <CloseX />
        <div className="model-viewer-head project-viewer-head">
          <h2>{props.title}</h2>
          <span className="muted small vault-path project-viewer-file">{name}</span>
          {view && !props.load && <span className="tag project-viewer-slicer">{slicerLabel(view.slicer)}</span>}
          <span style={{ flex: 1 }} />
          <div className="project-viewer-actions">
            <button className="btn small-btn" onClick={() => reset.current()} disabled={!view}>Reset view</button>
            <button className={`btn small-btn ${wire ? "on" : ""}`} aria-pressed={wire} onClick={() => setWire(!wire)} disabled={!view}>Wireframe</button>
            <button className="btn small-btn" onClick={props.onClose}>Close</button>
          </div>
        </div>

        {view && view.plates.length > 0 && (
          <div className="project-viewer-tabs" role="tablist" aria-label="Build plates">
            {view.plates.map((p) => {
              const count = plateCounts.get(p.index) ?? 0;
              const selected = p.index === activePlate;
              return (
                <button
                  key={p.index}
                  role="tab"
                  aria-selected={selected}
                  className={`project-viewer-tab ${selected ? "on" : ""}`}
                  onClick={() => setActivePlate(p.index)}
                >
                  <span>{plateLabel(p)}</span>
                  <span className="project-viewer-count">{count}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="model-viewer-stage project-viewer-stage" ref={box}>
          {(!view || loadingPlate) && !error && (
            <div className="model-viewer-msg project-viewer-loading muted">
              {!view ? "Reading the project…" : `Loading plate ${activePlate}…`}
            </div>
          )}
          {error && <div className="model-viewer-msg notice error">{error}</div>}
        </div>

        {view && view.filaments.length > 0 && (
          <div className="project-viewer-legend" aria-label="Filaments">
            {view.filaments.map((f) => {
              const used = usedFils.has(f.index);
              return (
                <div key={f.index} className={`project-viewer-fil ${used ? "used" : "unused"}`} title={f.name ?? `Filament ${f.index}`}>
                  <span className="project-viewer-swatch" style={{ backgroundColor: f.color }} aria-hidden="true" />
                  <span className="project-viewer-fil-idx">#{f.index}</span>
                  {f.kind && <span className="project-viewer-fil-kind">{f.kind}</span>}
                  {f.name && <span className="project-viewer-fil-name">{f.name}</span>}
                </div>
              );
            })}
          </div>
        )}

        {view && (
          <div className="muted small model-viewer-foot project-viewer-foot">
            Bed {Math.round(view.bed.width)} × {Math.round(view.bed.depth)} mm · {activeObjs.length} {activeObjs.length === 1 ? "object" : "objects"} · {activeTris.toLocaleString()} triangles
            {view.thinned ? " · simplified for the viewer (the file itself is unchanged)" : ""}
            {props.note ? ` · ${props.note}` : ""}
            <span className="project-viewer-hint"> · drag to turn, scroll to zoom, right-drag to move</span>
          </div>
        )}
      </div>
    </div>
  );
}
