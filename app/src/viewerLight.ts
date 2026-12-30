import type * as ThreeNS from "three";

/**
 * Light for looking at colors: a face that looks at you is about as bright as its
 * filament's color (that takes a sum of pi in three.js), and the sides are a bit
 * darker, so the shape shows. The lamp turns along with the camera.
 */
export function addColorLight(THREE: typeof ThreeNS, scene: ThreeNS.Scene, camera: ThreeNS.Camera): void {
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b8b8, 2));
  const lamp = new THREE.DirectionalLight(0xffffff, 1.3);
  lamp.position.set(0.3, 0.4, 1); // over your shoulder
  lamp.target.position.set(0, 0, -1);
  camera.add(lamp, lamp.target);
  scene.add(camera);
}
