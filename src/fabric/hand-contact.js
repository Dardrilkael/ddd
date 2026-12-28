/**
 * Fingertips of the 3D hands press the skin through the soft skin's own
 * beginPress / movePress / endPress interface. Pointer presses are unaffected.
 *
 * Only fingertips are tested (not palms or finger shafts), and the arms are not
 * contact targets.
 */
import * as THREE from 'three';

const DIGITS = ['thumb', 'index', 'middle', 'ring', 'little'];
const TIP_RADIUS = 0.04;   // scene units, about 9 mm
const RELEASE_GAP = 0.012; // hysteresis, so a grazing tip does not chatter
const RANGE = 0.12;        // furthest skin vertex considered for one tip
const PRESS_SIZE = 0.8;

export function createHandContact({softSkin, handRig, hands, surfaces}) {
  const active = new Map(); // 'side:digit' -> {id, normal}
  const point = new THREE.Vector3(), normal = new THREE.Vector3();

  /** Skin vertices near one hand: a single pass shared by its fingertips. */
  function gather(tips) {
    const box = new THREE.Box3().setFromPoints(tips).expandByScalar(RANGE);
    const {min, max} = box, found = [];
    surfaces().forEach((mesh, k) => {
      if (!mesh.visible) return;
      const source = softSkin.meshes[k];
      const at = mesh.geometry.getAttribute('position').array;
      const count = source.geometry.userData?.bodySurface?.armStart ?? at.length / 3;
      for (let i = 0, o = 0; i < count; i++, o += 3) {
        const x = at[o];
        if (x < min.x || x > max.x) continue;
        const y = at[o + 1], z = at[o + 2];
        if (y >= min.y && y <= max.y && z >= min.z && z <= max.z) found.push({mesh, source, i, x, y, z});
      }
    });
    return found;
  }

  function nearest(tip, candidates) {
    let best = RANGE * RANGE, found = null;
    for (const c of candidates) {
      const d = (tip.x - c.x) ** 2 + (tip.y - c.y) ** 2 + (tip.z - c.z) ** 2;
      if (d < best) { best = d; found = c; }
    }
    return found;
  }

  function release(key) {
    const press = active.get(key);
    if (press) softSkin.endPress(press.id);
    active.delete(key);
  }

  function touch(key, tip, candidates) {
    const hit = nearest(tip, candidates);
    if (!hit) return release(key);
    const {mesh, source, i} = hit;
    const at = mesh.geometry.getAttribute('position'), n = mesh.geometry.getAttribute('normal');
    // Distance above the undented skin, so a dent does not end its own contact.
    const height = point.copy(tip).sub(normal.fromBufferAttribute(at, i))
      .dot(normal.fromBufferAttribute(n, i)) - softSkin.depthAt(source, i);
    const depth = TIP_RADIUS - height;
    let press = active.get(key);
    if (depth <= (press ? -RELEASE_GAP : 0)) return release(key);
    // Sinking a whole tip radius into the skin is a full-strength press.
    const strength = Math.max(0.05, Math.min(1, depth / TIP_RADIUS));
    // Presses are addressed on the fitting-pose mesh, which shares vertex order.
    point.fromBufferAttribute(source.geometry.getAttribute('position'), i);
    normal.fromBufferAttribute(source.geometry.getAttribute('normal'), i).normalize();
    if (press) {
      const turned = press.normal.dot(normal) < 0.85;
      if (turned) press.normal.copy(normal);
      if (softSkin.movePress(press.id, point, turned ? normal : null, strength)) return;
    }
    const id = softSkin.beginPress(point, normal, {strength, radiusScale: PRESS_SIZE});
    if (id >= 0) active.set(key, {id, normal: normal.clone()});
  }

  return {
    /** Call once per frame, after the pose and before the soft skin steps. */
    update() {
      const joints = handRig.jointPositions();
      for (const {side, group} of hands) {
        const tips = [];
        for (const digit of DIGITS) {
          const key = side + ':' + digit, local = joints[side]?.[digit]?.tip;
          if (local) tips.push([key, local.clone().applyMatrix4(group.matrix)]);
          else release(key);
        }
        if (!tips.length) continue;
        const candidates = gather(tips.map(([, tip]) => tip));
        for (const [key, tip] of tips) touch(key, tip, candidates);
      }
    },
    release() { for (const key of [...active.keys()]) release(key); },
    get count() { return active.size; }
  };
}
