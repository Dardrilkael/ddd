/**
 * The single momentum layer of the soft body. Skin vertices are clustered into
 * particles; each swings about its place on the skeleton as a damped spring with
 * the natural frequency of its tissue. It is forced by the skeleton's own
 * acceleration and by the change in gravity direction as a limb turns, so there
 * are no per-motion gains. Offsets are in the fitting frame (Z up).
 * Skinning weights depend on position only, so mesh seams cannot tear.
 */
const CELL = 0.11, SUBSTEPS = 4, INFLUENCES = 4;
export const UNITS_PER_METRE = 4.5;
const GRAVITY = 9.81 * UNITS_PER_METRE;
const MAX_KICK = 5;
// Flesh moves as a mass. The offsets that are drawn are averaged over
// neighbouring particles this many times, so they do not crease the skin.
const SPREAD = 8;
// Heel pad and joints soften footfalls before they reach the tissue. Without
// this the walk cycle's change of standing foot arrives as a 5 g blow.
const CUSHION_HZ = 4;
const TELEPORT = 0.5;    // a jump this far is a reset, not a motion

/**
 * hz: natural frequency, damping: ratio, limit: largest swing in scene units.
 * Bust follows published free-vibration figures (about 4 Hz, 0.22); leg values
 * are estimates below those measured on runners' tensed muscles (15-23 Hz).
 * The soft parts are then set lower than life so that their swing can be seen.
 */
export const TISSUE_DYNAMICS = {
  bust: {hz: 3.5, damping: 0.2, limit: 0.22},
  abdomen: {hz: 4.5, damping: 0.25, limit: 0.15},
  hips: {hz: 4, damping: 0.22, limit: 0.16},
  waist: {hz: 6, damping: 0.3, limit: 0.09},
  thigh: {hz: 5.5, damping: 0.25, limit: 0.11},
  arm: {hz: 10, damping: 0.35, limit: 0.04},
  shoulder: {hz: 12, damping: 0.45, limit: 0.025},
  upperArm: {hz: 7, damping: 0.32, limit: 0.06},
  elbow: {hz: 18, damping: 0.68, limit: 0.008},
  forearm: {hz: 14, damping: 0.48, limit: 0.018},
  wrist: {hz: 20, damping: 0.7, limit: 0.005},
  neck: {hz: 14, damping: 0.5, limit: 0.012},
  calf: {hz: 14, damping: 0.35, limit: 0.04},
  back: {hz: 12, damping: 0.5, limit: 0.025},
  chest: {hz: 12, damping: 0.5, limit: 0.025},
  knee: {hz: 20, damping: 0.7, limit: 0.006},
  ankle: {hz: 20, damping: 0.7, limit: 0.006},
  foot: {hz: 20, damping: 0.7, limit: 0.004}
};

/** neighbourStart/neighbour: vertex adjacency of the skin, seams stitched. */
export function createBodyDynamics(rest, count, tissueOf, neighbourStart, neighbour) {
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
  let linkCompliance = 1;
  for (const node of nodes) {
    for (let k = 0; k < 3; k++) home[node.id * 3 + k] = node.sum[k] / node.members.length;
    let best = Infinity;
    for (const i of node.members) {
      const d = Math.hypot(...[0, 1, 2].map(k => rest[i * 3 + k] - home[node.id * 3 + k]));
      if (d < best) { best = d; anchor[node.id] = i; }
    }
  }
  /** Re-read the tissue of every particle; firmness scales the stiffness. */
  // Each particle's neighbours, end to end in one flat list, which is much
  // faster to walk than a set per particle.
  const firstNear = new Int32Array(size + 1);
  nodes.forEach((node, n) => { firstNear[n + 1] = firstNear[n] + node.near.size; });
  const near = Int32Array.from(nodes.flatMap(node => [...node.near]));
  const spare = new Float64Array(size * 3);
  /** Average each particle's values with its neighbours, several times. */
  function spread(field, stride, passes) {
    const length = size * stride;
    let from = field, to = spare;
    for (let pass = 0; pass < passes; pass++) {
      for (let n = 0; n < size; n++) {
        const start = firstNear[n], end = firstNear[n + 1], share = end - start + 1;
        for (let k = 0; k < stride; k++) {
          let sum = from[n * stride + k];
          for (let e = start; e < end; e++) sum += from[near[e] * stride + k];
          to[n * stride + k] = sum / share;
        }
      }
      const swap = from; from = to; to = swap;
    }
    if (from !== field) for (let i = 0; i < length; i++) field[i] = from[i];
    return field;
  }
  // The bust sags only a little here, so that it does not droop as a block; the
  // breast volume carries its weight. It still swings in full.
  const sagShare = Float64Array.from(nodes, node =>
    1 - 0.8 * node.members.filter(i => tissueOf(i) === 'bust').length / node.members.length);
  spread(sagShare, 1, 12);
  function tune(stiffnessScale = 1, elasticityScale = 1) {
    const elasticity = Math.max(0.25, Math.min(2, Number(elasticityScale) || 1));
    const frequencyScale = Math.sqrt(stiffnessScale / elasticity);
    const amplitudeScale = Math.sqrt(elasticity);
    linkCompliance = elasticity;
    for (const node of nodes) {
      let hz = 0, ratio = 0, most = 0;
      for (const i of node.members) {
        const tissue = TISSUE_DYNAMICS[tissueOf(i)];
        hz += tissue.hz; ratio += tissue.damping; most += tissue.limit;
      }
      const n = node.members.length;
      omega[node.id] = 2 * Math.PI * hz / n * frequencyScale;
      zeta[node.id] = ratio / n;
      limit[node.id] = most / n * amplitudeScale;
    }
  }
  tune();
  for (const a of nodes) {
    for (const id of a.near) {
      if (id <= a.id) continue;
      const length = Math.hypot(...[0, 1, 2].map(k => home[id * 3 + k] - home[a.id * 3 + k]));
      if (length > 1e-4) links.push(a.id, id, length);
    }
  }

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
  // Velocity change of the skeleton at each particle in the latest drive.
  const kicked = new Float64Array(size * 3);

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

  const shown = new Float64Array(size * 3);
  const show = () => {
    shown.set(u); spread(shown, 3, SPREAD);
    // With no pose sag the steady shape is flat, and averaging it changes nothing.
    steady.set(su);
    if (su.some(value => value !== 0)) spread(steady, 3, SPREAD);
  };
  let active = false, hop = 0, clock = 0;
  // A small hop on the spot: 2.5 Hz, about 0.27 g of body acceleration.
  const hopAt = () => hop > 0 ? 12 * Math.sin(clock * 2 * Math.PI * 2.5) : 0;
  /**
   * sample(vertex) returns {points, rotation, index} of the posed skeleton
   * motion, or null for a vertex that is at its fitting position.
   */
  function drive(sample, dt) {
    if (!(dt > 0)) return;
    let any = false;
    kicked.fill(0);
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
      kicked[o] = kx; kicked[o + 1] = ky; kicked[o + 2] = kz;
      if (kick > 1e-3 || Math.hypot(sag[o], sag[o + 1], sag[o + 2]) > 0.05) any = true;
    }
    // The tissue lags: it receives the opposite of the skeleton's velocity change.
    for (let i = 0; i < size * 3; i++) v[i] -= kicked[i];
    driven = any;
    if (any) active = true;
  }

  // The same particles under the pose sag alone, critically damped. What is
  // left of u after taking this away is the answer to the body's motion.
  const su = new Float64Array(size * 3), sv = new Float64Array(size * 3);
  const steady = new Float64Array(size * 3);

  function substep(h) {
    if (hop > 0) {
      hop -= h;
      clock += h;
    }
    const az = hopAt();
    integrate(su, sv, 0, h, true);
    return integrate(u, v, az, h, false);
  }

  function integrate(u, v, az, h, settled) {
    before.set(u);
    for (let n = 0; n < size; n++) {
      const o = n * 3, w = omega[n];
      // Tissue stiffens as it stretches.
      const stretch = (u[o] ** 2 + u[o + 1] ** 2 + u[o + 2] ** 2) / limit[n] ** 2;
      const spring = w * w * (1 + 2 * stretch), drag = 2 * (settled ? 1 : zeta[n]) * w;
      v[o] += (sag[o] * sagShare[n] - spring * u[o] - drag * v[o]) * h;
      v[o + 1] += (sag[o + 1] * sagShare[n] - spring * u[o + 1] - drag * v[o + 1]) * h;
      v[o + 2] += (sag[o + 2] * sagShare[n] + az - spring * u[o + 2] - drag * v[o + 2]) * h;
      u[o] += v[o] * h; u[o + 1] += v[o + 1] * h; u[o + 2] += v[o + 2] * h;
    }
    const alpha = 0.0008 * linkCompliance / (h * h);
    for (let l = 0; l < links.length; l += 3) {
      const a = links[l] * 3, b = links[l + 1] * 3;
      const x = home[b] + u[b] - home[a] - u[a], y = home[b + 1] + u[b + 1] - home[a + 1] - u[a + 1];
      const z = home[b + 2] + u[b + 2] - home[a + 2] - u[a + 2];
      const length = Math.sqrt(x * x + y * y + z * z) || 1;
      const s = (length - links[l + 2]) / (2 + alpha) / length;
      u[a] += x * s; u[a + 1] += y * s; u[a + 2] += z * s;
      u[b] -= x * s; u[b + 1] -= y * s; u[b + 2] -= z * s;
    }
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
    u.fill(0); v.fill(0); su.fill(0); sv.fill(0); steady.fill(0); shown.fill(0); sag.fill(0); moving.fill(0); at.set(home0);
    hop = 0; active = false; driven = false;
  }

  return {
    get active() { return active; },
    get size() { return size; },
    /** Vertical acceleration of a bounce in progress. */
    get hop() { return hopAt(); },
    anchors: anchor,
    tune,
    drive,
    /**
     * What the latest drive did to the tissue around these vertices: adds its
     * velocity change to kick, and writes the standing gravity change to pull.
     */
    motionAt(vertices, kick, pull) {
      pull[0] = pull[1] = pull[2] = 0;
      for (const i of vertices) {
        const o = ids[i * INFLUENCES] * 3;
        for (let k = 0; k < 3; k++) {
          kick[k] -= kicked[o + k] / vertices.length;
          pull[k] += sag[o + k] / vertices.length;
        }
      }
    },
    step(dt) {
      if (!active) return false;
      let energy = 0;
      for (let s = 0; s < SUBSTEPS; s++) energy = substep(dt / SUBSTEPS);
      if (hop <= 0 && !driven && energy < 2e-4) { u.fill(0); v.fill(0); su.fill(0); sv.fill(0); active = false; }
      show();
      return true;
    },
    offset(i, out) {
      let x = 0, y = 0, z = 0;
      for (let k = i * INFLUENCES, end = k + INFLUENCES; k < end; k++) {
        const o = ids[k] * 3, w = weights[k];
        x += shown[o] * w; y += shown[o + 1] * w; z += shown[o + 2] * w;
      }
      out[0] = x; out[1] = y; out[2] = z;
      return out;
    },
    /** The part of offset() that the body's motion causes, without the pose sag. */
    momentum(i, out) {
      out[0] = out[1] = out[2] = 0;
      for (let k = i * INFLUENCES, end = k + INFLUENCES; k < end; k++) {
        const o = ids[k] * 3, w = weights[k];
        for (let c = 0; c < 3; c++) out[c] += (shown[o + c] - steady[o + c]) * w;
      }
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
