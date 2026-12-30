/**
 * The single momentum layer of the soft body. Skin vertices are clustered into
 * particles; each swings about its place on the skeleton as a damped spring with
 * the natural frequency of its tissue. It is forced by the skeleton's own
 * acceleration and by the change in gravity direction as a limb turns, so there
 * are no per-motion gains. Offsets are in the fitting frame (Z up).
 * Skinning weights depend on position only, so mesh seams cannot tear.
 */
import {solveNeoHookeanXPBD} from './xpbd-neo-hookean.js';

const CELL = 0.11, SUBSTEPS = 4, INFLUENCES = 4;
export const UNITS_PER_METRE = 4.5;
const GRAVITY = 9.81 * UNITS_PER_METRE;
const MAX_KICK = 5;      // velocity change per frame, units/s
// Heel pad and joints soften footfalls before they reach the tissue. Without
// this the walk cycle's change of standing foot arrives as a 5 g blow.
const CUSHION_HZ = 4;
const TELEPORT = 0.5;    // a jump this far is a reset, not a motion

/**
 * hz: natural frequency, damping: ratio, limit: largest swing in scene units.
 * Bust follows published free-vibration figures (about 4 Hz, 0.22); leg values
 * are estimates below those measured on runners' tensed muscles (15-23 Hz).
 * The others are estimates.
 */
export const TISSUE_DYNAMICS = {
  bust: {hz: 4, damping: 0.22, limit: 0.18, material: 0.72},
  abdomen: {hz: 6.5, damping: 0.3, limit: 0.1, material: 0.62},
  hips: {hz: 7, damping: 0.3, limit: 0.1, material: 0.72},
  waist: {hz: 9, damping: 0.35, limit: 0.06, material: 0.85},
  thigh: {hz: 10, damping: 0.3, limit: 0.06, material: 0.95},
  arm: {hz: 10, damping: 0.35, limit: 0.04, material: 0.9},
  shoulder: {hz: 12, damping: 0.45, limit: 0.025, material: 1.15},
  upperArm: {hz: 10, damping: 0.38, limit: 0.04, material: 0.95},
  elbow: {hz: 18, damping: 0.68, limit: 0.008, material: 1.35},
  forearm: {hz: 14, damping: 0.48, limit: 0.018, material: 1.15},
  wrist: {hz: 20, damping: 0.7, limit: 0.005, material: 1.5},
  neck: {hz: 14, damping: 0.5, limit: 0.012, material: 1.25},
  calf: {hz: 14, damping: 0.35, limit: 0.04, material: 1.05},
  back: {hz: 12, damping: 0.5, limit: 0.025, material: 1.25},
  chest: {hz: 12, damping: 0.5, limit: 0.025, material: 1.25},
  knee: {hz: 20, damping: 0.7, limit: 0.006, material: 1.55},
  ankle: {hz: 20, damping: 0.7, limit: 0.006, material: 1.6},
  foot: {hz: 20, damping: 0.7, limit: 0.004, material: 1.7}
};

/** neighbourStart/neighbour: vertex adjacency of the skin, seams stitched. */
export function createBodyDynamics(rest, count, tissueOf, neighbourStart, neighbour, faces = []) {
  // One particle per connected patch of skin in a cell. An arm resting against
  // the waist shares the cell but not the particle.
  const cell = Array.from({length: count}, (_, i) =>
    [0, 1, 2].map(k => Math.floor(rest[i * 3 + k] / CELL)).join(','));
  const parent = Int32Array.from({length: count}, (_, i) => i);
  const root = i => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const eachEdge = visit => {
    for (let i = 0; i < count; i++) {
      for (let p = neighbourStart[i]; p < neighbourStart[i + 1]; p++) visit(i, neighbour[p]);
    }
  };
  eachEdge((i, j) => { if (cell[i] === cell[j]) parent[root(i)] = root(j); });
  const nodes = [], nodeOf = new Int32Array(count), byRoot = new Map();
  for (let i = 0; i < count; i++) {
    const r = root(i);
    let node = byRoot.get(r);
    if (!node) {
      node = {id: nodes.length, sum: [0, 0, 0], members: [], near: new Set()};
      byRoot.set(r, node);
      nodes.push(node);
    }
    nodeOf[i] = node.id;
    for (let k = 0; k < 3; k++) node.sum[k] += rest[i * 3 + k];
    node.members.push(i);
  }
  eachEdge((i, j) => {
    if (nodeOf[i] === nodeOf[j]) return;
    nodes[nodeOf[i]].near.add(nodeOf[j]);
    nodes[nodeOf[j]].near.add(nodeOf[i]);
  });
  const size = nodes.length;
  const home = new Float64Array(size * 3), u = new Float64Array(size * 3);
  const v = new Float64Array(size * 3), before = new Float64Array(size * 3);
  const omega = new Float64Array(size), zeta = new Float64Array(size), limit = new Float64Array(size);
  const links = [];
  // The vertex nearest each particle reports how the skeleton moves it.
  const anchor = new Int32Array(size);
  let materialCompliance = 1;
  const materialStiffness = new Float64Array(size);
  let linkBaseWeight = null, areaBaseWeight = null;
  for (const node of nodes) {
    for (let k = 0; k < 3; k++) home[node.id * 3 + k] = node.sum[k] / node.members.length;
    let best = Infinity;
    for (const i of node.members) {
      const d = Math.hypot(...[0, 1, 2].map(k => rest[i * 3 + k] - home[node.id * 3 + k]));
      if (d < best) { best = d; anchor[node.id] = i; }
    }
  }
  /** Re-read the tissue of every particle; firmness scales the stiffness. */
  function tune(stiffnessScale = 1, elasticityScale = 1) {
    const firmness = Math.max(0.25, Math.min(3, Number(stiffnessScale) || 1));
    const elasticity = Math.max(0.25, Math.min(2, Number(elasticityScale) || 1));
    const frequencyScale = Math.sqrt(firmness / elasticity);
    const amplitudeScale = Math.sqrt(elasticity);
    // Firm tissue is less compliant; the global elasticity slider softens
    // both the inertial springs and the membrane material together.
    materialCompliance = elasticity / firmness;
    for (const node of nodes) {
      let hz = 0, ratio = 0, most = 0, modulus = 0;
      for (const i of node.members) {
        const tissue = TISSUE_DYNAMICS[tissueOf(i)];
        hz += tissue.hz; ratio += tissue.damping; most += tissue.limit;
        modulus += tissue.material;
      }
      const n = node.members.length;
      omega[node.id] = 2 * Math.PI * hz / n * frequencyScale;
      zeta[node.id] = ratio / n;
      limit[node.id] = most / n * amplitudeScale;
      materialStiffness[node.id] = modulus / n;
    }
    // Region material coefficients modulate the constraints as well as the
    // inertial springs: softer regions shear and spread more readily.
    if (linkBaseWeight) {
      for (let link = 0; link < links.length; link += 4) {
        const a = links[link], b = links[link + 1];
        links[link + 3] = linkBaseWeight[link / 4] * Math.sqrt(materialStiffness[a] * materialStiffness[b]);
      }
    }
    if (areaBaseWeight) {
      for (let tri = 0; tri < triangles.length; tri += 5) {
        const a = triangles[tri], b = triangles[tri + 1], c = triangles[tri + 2];
        triangles[tri + 4] = areaBaseWeight[tri / 5]
          * (materialStiffness[a] + materialStiffness[b] + materialStiffness[c]) / 3;
      }
    }
  }
  const directPairs = new Set();
  const pairKey = (a, b) => a < b ? a + ':' + b : b + ':' + a;
  for (const a of nodes) {
    for (const id of a.near) {
      if (id <= a.id) continue;
      const length = Math.hypot(home[id * 3] - home[a.id * 3],
        home[id * 3 + 1] - home[a.id * 3 + 1], home[id * 3 + 2] - home[a.id * 3 + 2]);
      if (length > 1e-4) {
        links.push(a.id, id, length, 1);
        directPairs.add(pairKey(a.id, id));
      }
    }
  }

  // A membrane needs shear resistance, not just springs along mesh edges.
  // Add a bounded set of two-ring diagonals between neighbours of each node.
  const shearPairs = new Set();
  const maxShearLinks = size * 5;
  let shearCount = 0;
  for (const centre of nodes) {
    const around = [...centre.near].sort((a, b) => a - b);
    for (let i = 0; i < around.length && shearCount < maxShearLinks; i++) {
      for (let j = i + 1; j < around.length && shearCount < maxShearLinks; j++) {
        const a = around[i], b = around[j], key = pairKey(a, b);
        if (directPairs.has(key) || shearPairs.has(key)) continue;
        const length = Math.hypot(home[b * 3] - home[a * 3],
          home[b * 3 + 1] - home[a * 3 + 1], home[b * 3 + 2] - home[a * 3 + 2]);
        if (!(length > 1e-4 && length <= CELL * 2.05)) continue;
        links.push(a, b, length, 0.55);
        shearPairs.add(key);
        shearCount++;
      }
    }
  }

  // Project the actual render triangles onto the coarse particles. Unique
  // coarse triangles provide an areal constraint for each patch of skin.
  const triangles = [];
  const triangleKeys = new Set();
  for (let face = 0; face + 2 < faces.length; face += 3) {
    const ia = faces[face], ib = faces[face + 1], ic = faces[face + 2];
    if (ia < 0 || ib < 0 || ic < 0 || ia >= count || ib >= count || ic >= count) continue;
    const a = nodeOf[ia], b = nodeOf[ib], c = nodeOf[ic];
    if (a === b || b === c || c === a) continue;
    const sorted = [a, b, c].sort((x, y) => x - y);
    const key = sorted.join(':');
    if (triangleKeys.has(key)) continue;
    const ao = a * 3, bo = b * 3, co = c * 3;
    const abx = home[bo] - home[ao], aby = home[bo + 1] - home[ao + 1], abz = home[bo + 2] - home[ao + 2];
    const acx = home[co] - home[ao], acy = home[co + 1] - home[ao + 1], acz = home[co + 2] - home[ao + 2];
    const cx = aby * acz - abz * acy, cy = abz * acx - abx * acz, cz = abx * acy - aby * acx;
    const area = 0.5 * Math.hypot(cx, cy, cz);
    if (!(area > 1e-6)) continue;
    triangleKeys.add(key);
    triangles.push(a, b, c, area, 1);
  }

  // Equal average particle mass, with member-count weighting for unusually
  // large/small cells so the XPBD corrections remain balanced.
  const inverseMass = new Float64Array(size);
  const averageMembers = count / Math.max(1, size);
  for (const node of nodes) inverseMass[node.id] = averageMembers / node.members.length;
  linkBaseWeight = new Float64Array(links.length / 4);
  for (let link = 0; link < links.length; link += 4) linkBaseWeight[link / 4] = links[link + 3];
  areaBaseWeight = new Float64Array(triangles.length / 5);
  areaBaseWeight.fill(1);
  tune();
  const linkLambda = new Float64Array(links.length / 4);
  const areaLambda = new Float64Array(triangles.length / 5);

  // A vertex follows the particles within two steps of its own, over the skin.
  const ring = nodes.map(node => {
    const found = new Set([node.id, ...node.near]);
    for (const id of node.near) for (const next of nodes[id].near) found.add(next);
    return [...found];
  });
  const ids = new Int32Array(count * INFLUENCES), weights = new Float32Array(count * INFLUENCES);
  const best = new Float64Array(INFLUENCES);
  for (let i = 0; i < count; i++) {
    const at = i * INFLUENCES;
    best.fill(0);
    for (const id of ring[nodeOf[i]]) {
      const d = Math.hypot(rest[i * 3] - home[id * 3], rest[i * 3 + 1] - home[id * 3 + 1],
        rest[i * 3 + 2] - home[id * 3 + 2]);
      let w = Math.max(0, 1 - d / (1.6 * CELL)) ** 3, node = id;
      for (let k = 0; k < INFLUENCES && w > 0; k++) {
        if (w <= best[k]) continue;
        const nextW = best[k], nextNode = ids[at + k];
        best[k] = w; ids[at + k] = node;
        w = nextW; node = nextNode;
      }
    }
    const total = best.reduce((sum, w) => sum + w, 0);
    if (total > 0) for (let k = 0; k < INFLUENCES; k++) weights[at + k] = best[k] / total;
    else { ids[at] = nodeOf[i]; weights[at] = 1; }
  }

  // Skeleton motion of each particle: last position and velocity, and the change
  // of gravity seen in its own frame.
  const at = new Float64Array(size * 3), moving = new Float64Array(size * 3), sag = new Float64Array(size * 3);
  const home0 = Float64Array.from({length: size * 3}, (_, i) => rest[anchor[i / 3 | 0] * 3 + i % 3]);
  at.set(home0);
  let driven = false;

  /** Rotate (x, y, z) by the inverse of the unit quaternion at q[o]. */
  const out = [0, 0, 0];
  function unturn(q, o, x, y, z) {
    const qx = -q[o], qy = -q[o + 1], qz = -q[o + 2], qw = q[o + 3];
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    out[0] = x + qw * tx + qy * tz - qz * ty;
    out[1] = y + qw * ty + qz * tx - qx * tz;
    out[2] = z + qw * tz + qx * ty - qy * tx;
    return out;
  }

  let active = false, hop = 0, clock = 0, materialStrain = 0;
  /**
   * sample(vertex) returns {points, rotation, index} of the posed skeleton
   * motion, or null for a vertex that is at its fitting position.
   */
  function drive(sample, dt) {
    if (!(dt > 0)) return;
    let any = false;
    const soften = 1 - Math.exp(-2 * Math.PI * CUSHION_HZ * dt);
    for (let n = 0; n < size; n++) {
      const o = n * 3, pose = sample?.(anchor[n]);
      let dx = 0, dy = 0, dz = 0;
      for (let k = 0; k < 3; k++) {
        const x = pose ? pose.points[pose.index * 3 + k] : home0[o + k];
        const step = x - at[o + k];
        if (k === 0) dx = step; else if (k === 1) dy = step; else dz = step;
        at[o + k] = x;
      }
      if (Math.hypot(dx, dy, dz) > TELEPORT) { moving.fill(0, o, o + 3); continue; }
      let kx = (dx / dt - moving[o]) * soften, ky = (dy / dt - moving[o + 1]) * soften;
      let kz = (dz / dt - moving[o + 2]) * soften;
      moving[o] += kx; moving[o + 1] += ky; moving[o + 2] += kz;
      const kick = Math.hypot(kx, ky, kz);
      if (kick > MAX_KICK) { const s = MAX_KICK / kick; kx *= s; ky *= s; kz *= s; }
      if (pose) {
        const q = pose.index * 4;
        const k = unturn(pose.rotation, q, kx, ky, kz);
        kx = k[0]; ky = k[1]; kz = k[2];
        const g = unturn(pose.rotation, q, 0, 0, -GRAVITY);
        sag[o] = g[0]; sag[o + 1] = g[1]; sag[o + 2] = g[2] + GRAVITY;
      } else sag.fill(0, o, o + 3);
      // The tissue lags: it receives the opposite of the skeleton's velocity change.
      v[o] -= kx; v[o + 1] -= ky; v[o + 2] -= kz;
      if (kick > 1e-3 || Math.hypot(sag[o], sag[o + 1], sag[o + 2]) > 0.05) any = true;
    }
    driven = any;
    if (any) active = true;
  }

  function substep(h) {
    let az = 0;
    if (hop > 0) {
      hop -= h;
      clock += h;
      // A small hop on the spot: 2.5 Hz, about 0.27 g of body acceleration.
      az = 12 * Math.sin(clock * 2 * Math.PI * 2.5);
    }
    before.set(u);
    for (let n = 0; n < size; n++) {
      const o = n * 3, w = omega[n];
      // Tissue stiffens as it stretches.
      const stretch = (u[o] ** 2 + u[o + 1] ** 2 + u[o + 2] ** 2) / limit[n] ** 2;
      const spring = w * w * (1 + 2 * stretch), drag = 2 * zeta[n] * w;
      v[o] += (sag[o] - spring * u[o] - drag * v[o]) * h;
      v[o + 1] += (sag[o + 1] - spring * u[o + 1] - drag * v[o + 1]) * h;
      v[o + 2] += (sag[o + 2] + az - spring * u[o + 2] - drag * v[o + 2]) * h;
      u[o] += v[o] * h; u[o + 1] += v[o + 1] * h; u[o + 2] += v[o + 2] * h;
    }
    // Stretch, two-ring shear and triangle-area constraints form the coarse
    // compressible membrane material. Five small XPBD iterations keep it stable.
    materialStrain = Math.max(materialStrain, solveNeoHookeanXPBD(
      u, home, links, triangles, inverseMass, h, materialCompliance, 5, linkLambda, areaLambda));
    let energy = 0;
    for (let n = 0; n < size; n++) {
      const i = n * 3;
      const length = Math.sqrt(u[i] ** 2 + u[i + 1] ** 2 + u[i + 2] ** 2);
      const most = 1.5 * limit[n];
      const scale = length > most ? most / length : 1;
      for (let k = 0; k < 3; k++) {
        u[i + k] *= scale;
        v[i + k] = (u[i + k] - before[i + k]) / h;
        energy = Math.max(energy, Math.abs(u[i + k]), Math.abs(v[i + k]) * 0.05);
      }
    }
    return energy;
  }

  function reset() {
    u.fill(0); v.fill(0); sag.fill(0); moving.fill(0); at.set(home0);
    hop = 0; active = false; driven = false;
  }

  return {
    get active() { return active; },
    get size() { return size; },
    get materialLinkCount() { return links.length / 4; },
    get materialTriangleCount() { return triangles.length / 5; },
    get materialStrain() { return materialStrain; },
    anchors: anchor,
    tune,
    drive,
    step(dt) {
      if (!active) return false;
      let energy = 0;
      materialStrain = 0;
      for (let s = 0; s < SUBSTEPS; s++) energy = substep(dt / SUBSTEPS);
      if (hop <= 0 && !driven && energy < 2e-4) { u.fill(0); v.fill(0); active = false; }
      return true;
    },
    offset(i, out) {
      let x = 0, y = 0, z = 0;
      for (let k = i * INFLUENCES, end = k + INFLUENCES; k < end; k++) {
        const o = ids[k] * 3, w = weights[k];
        x += u[o] * w; y += u[o + 1] * w; z += u[o + 2] * w;
      }
      out[0] = x; out[1] = y; out[2] = z;
      return out;
    },
    impulse(point, direction, speed = 0.6, radius = 0.2) {
      for (let i = 0; i < size; i++) {
        const d = Math.hypot(home[i * 3] - point.x, home[i * 3 + 1] - point.y, home[i * 3 + 2] - point.z);
        if (d >= radius) continue;
        const s = speed * (1 - d / radius);
        v[i * 3] += direction.x * s; v[i * 3 + 1] += direction.y * s; v[i * 3 + 2] += direction.z * s;
        active = true;
      }
    },
    bounce() { hop = 0.8; clock = 0; active = true; },
    reset
  };
}
