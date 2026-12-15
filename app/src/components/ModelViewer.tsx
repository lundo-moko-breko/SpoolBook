import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { VaultMesh } from "../types";

/**
 * A 3D look at one model file (STL, OBJ or .3mf) from the Vault. Drag to turn,
 * scroll or pinch to zoom, right-drag to move. three.js loads only when a
 * viewer opens, so the rest of the app stays light.
 */
export default function ModelViewer(props: { id: string; path: string; work?: boolean; title: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [mesh, setMesh] = useState<VaultMesh | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wire, setWire] = useState(false);
  const reset = useRef<() => void>(() => {});
  const setWireRef = useRef<(on: boolean) => void>(() => {});

  useEffect(() => {
    let gone = false;
    setMesh(null);
    setError(null);
    api
      .vaultMesh(props.id, props.path, props.work)
      .then((m) => !gone && setMesh(m))
      .catch((e) => !gone && setError(String(e).replace(/^Error: /, "")));
    return () => {
      gone = true;
    };
  }, [props.id, props.path, props.work]);

  useEffect(() => {
    if (!mesh || !box.current) return;
    const el = box.current;
    let stop = () => {};
    let gone = false;
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      if (gone) return;
      const css = getComputedStyle(document.documentElement);
      const color = (name: string, fallback: string) => new THREE.Color((css.getPropertyValue(name).trim() || fallback) as string);

      const bin = atob(mesh.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const pos = new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      const center = new THREE.Vector3();
      bb.getCenter(center);
      // Sit it on the plate, centered.
      geo.translate(-center.x, -center.y, -bb.min.z);
      const sz = new THREE.Vector3();
      bb.getSize(sz);
      const span = Math.max(sz.x, sz.y, sz.z, 1);

      const scene = new THREE.Scene();
      scene.background = color("--panel-2", "#f0ebdf");
      const mat = new THREE.MeshStandardMaterial({ color: color("--accent", "#5b3fa8"), roughness: 0.6, metalness: 0.05, flatShading: false });
      const obj = new THREE.Mesh(geo, mat);
      scene.add(obj);
      // A plate grid under it, 10 mm squares.
      const gridSize = Math.ceil((Math.max(sz.x, sz.y) * 1.6) / 10) * 10;
      const grid = new THREE.GridHelper(gridSize, gridSize / 10, color("--ink-3", "#8a829c"), color("--line", "#e2dccd"));
      grid.rotation.x = Math.PI / 2;
      scene.add(grid);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x444466, 1.6));
      const sun = new THREE.DirectionalLight(0xffffff, 1.4);
      sun.position.set(span, -span, span * 2);
      scene.add(sun);

      const w = el.clientWidth || 600;
      const h = el.clientHeight || 400;
      const camera = new THREE.PerspectiveCamera(35, w / h, span / 100, span * 50);
      camera.up.set(0, 0, 1);
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(w, h);
      el.appendChild(renderer.domElement);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      const home = () => {
        const target = new THREE.Vector3(0, 0, sz.z / 2);
        camera.position.set(span * 1.4, -span * 1.9, span * 1.3 + sz.z / 2);
        controls.target.copy(target);
        controls.update();
      };
      home();
      reset.current = home;
      setWireRef.current = (on) => {
        mat.wireframe = on;
      };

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
        geo.dispose();
        mat.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
    })().catch((e) => !gone && setError(`The viewer couldn't start: ${String(e).replace(/^Error: /, "")}`));
    return () => {
      gone = true;
      stop();
    };
  }, [mesh]);

  useEffect(() => {
    setWireRef.current(wire);
  }, [wire, mesh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onClose]);

  const name = props.path.split("/").pop() ?? props.path;
  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal model-viewer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`3D view of ${name}`}>
        <div className="model-viewer-head">
          <h2>{props.title}</h2>
          <span className="muted small vault-path">{name}</span>
          <span style={{ flex: 1 }} />
          <button className="btn small-btn" onClick={() => reset.current()} disabled={!mesh}>Reset view</button>
          <button className={`btn small-btn ${wire ? "on" : ""}`} aria-pressed={wire} onClick={() => setWire(!wire)} disabled={!mesh}>Wireframe</button>
          <button className="btn small-btn" onClick={props.onClose}>Close</button>
        </div>
        <div className="model-viewer-stage" ref={box}>
          {!mesh && !error && <div className="model-viewer-msg muted">Reading the model…</div>}
          {error && <div className="model-viewer-msg notice error">{error}</div>}
        </div>
        {mesh && (
          <div className="muted small model-viewer-foot">
            {mesh.size.map((n) => n.toFixed(1)).join(" × ")} mm · {mesh.triangles.toLocaleString()} triangles
            {mesh.thinned ? " · simplified for the viewer (the file itself is unchanged)" : ""} · drag to turn, scroll to zoom, right-drag to move
          </div>
        )}
      </div>
    </div>
  );
}
