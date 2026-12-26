/**
 * Whole-body XPBD. Skin vertices are clustered into particles joined by distance
 * constraints and tethered to their fitting position (the skeleton). The fitting
 * shape is the equilibrium under gravity, so only changes in motion move tissue.
 * Skinning weights depend on position only, so mesh seams cannot tear.
 */
const CELL = 0.09, SUBSTEPS = 8, MAX_OFFSET = 0.05, DAMPING = 3.5;

export function createBodyDynamics(rest, count, softnessOf) {
  const key = (x, y, z) => x + ',' + y + ',' + z;
  const cells = new Map(), nodes = [];
  for (let i = 0; i < count; i++) {
    const c = [0, 1, 2].map(k => Math.floor(rest[i * 3 + k] / CELL));
    let node = cells.get(key(...c));
    if (!node) {
      node = {c, id: nodes.length, sum: [0, 0, 0], soft: 0, n: 0};
      cells.set(key(...c), node);
      nodes.push(node);
    }
    for (let k = 0; k < 3; k++) node.sum[k] += rest[i * 3 + k];
    node.soft += softnessOf(i);
    node.n++;
  }
  const size = nodes.length;
  const home = new Float64Array(size * 3), u = new Float64Array(size * 3);
  const v = new Float64Array(size * 3), before = new Float64Array(size * 3);
  const tether = new Float64Array(size), links = [];
  const near = (c, visit) => {
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const other = cells.get(key(c[0] + x, c[1] + y, c[2] + z));
      if (other) visit(other);
    }
  };
  for (const node of nodes) {
    for (let k = 0; k < 3; k++) home[node.id * 3 + k] = node.sum[k] / node.n;
    // Compliance: soft tissue hangs loosely from the bone, firm tissue tightly.
    tether[node.id] = 0.0004 + 0.006 * (node.soft / node.n) ** 2;
  }
  for (const a of nodes) near(a.c, b => {
    if (b.id <= a.id) return;
    const length = Math.hypot(...[0, 1, 2].map(k => home[b.id * 3 + k] - home[a.id * 3 + k]));
    if (length > 1e-4 && length < 1.8 * CELL) links.push(a.id, b.id, length);
  });

  const ids = new Int32Array(count * 6), weights = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) {
    const found = [];
    near([0, 1, 2].map(k => Math.floor(rest[i * 3 + k] / CELL)), node => {
      const d = Math.hypot(...[0, 1, 2].map(k => rest[i * 3 + k] - home[node.id * 3 + k]));
      const w = Math.max(0, 1 - d / (1.6 * CELL)) ** 3;
      if (w > 0) found.push([w, node.id]);
    });
    found.sort((a, b) => b[0] - a[0]);
    found.length = Math.min(found.length, 6);
    const total = found.reduce((sum, f) => sum + f[0], 0) || 1;
    found.forEach(([w, id], k) => { ids[i * 6 + k] = id; weights[i * 6 + k] = w / total; });
  }

  let active = false, hop = 0, clock = 0;
  function substep(h) {
    let ay = 0, az = 0;
    if (hop > 0) {
      hop -= h;
      clock += h;
      // Body frame acceleration of a small double hop, felt as -a by the tissue.
      az = -2.2 * Math.sin(clock * 16);
      ay = -0.5 * Math.sin(clock * 8);
    }
    before.set(u);
    const drag = Math.exp(-DAMPING * h);
    for (let i = 0; i < size * 3; i++) {
      v[i] = v[i] * drag + (i % 3 === 2 ? az : i % 3 === 1 ? ay : 0) * h;
      u[i] += v[i] * h;
    }
    const h2 = h * h;
    for (let i = 0; i < size; i++) {
      const s = 1 / (1 + tether[i] / h2);
      for (let k = 0; k < 3; k++) u[i * 3 + k] -= u[i * 3 + k] * s;
    }
    const alpha = 0.0008 / h2;
    for (let l = 0; l < links.length; l += 3) {
      const a = links[l] * 3, b = links[l + 1] * 3;
      const x = home[b] + u[b] - home[a] - u[a], y = home[b + 1] + u[b + 1] - home[a + 1] - u[a + 1];
      const z = home[b + 2] + u[b + 2] - home[a + 2] - u[a + 2];
      const length = Math.hypot(x, y, z) || 1;
      const s = (length - links[l + 2]) / (2 + alpha) / length;
      u[a] += x * s; u[a + 1] += y * s; u[a + 2] += z * s;
      u[b] -= x * s; u[b + 1] -= y * s; u[b + 2] -= z * s;
    }
    let energy = 0;
    for (let i = 0; i < size * 3; i += 3) {
      const length = Math.hypot(u[i], u[i + 1], u[i + 2]);
      const scale = length > MAX_OFFSET ? MAX_OFFSET / length : 1;
      for (let k = 0; k < 3; k++) {
        u[i + k] *= scale;
        v[i + k] = (u[i + k] - before[i + k]) / h;
        energy = Math.max(energy, Math.abs(u[i + k]), Math.abs(v[i + k]) * 0.05);
      }
    }
    return energy;
  }

  return {
    get active() { return active; },
    get size() { return size; },
    step(dt) {
      if (!active) return false;
      let energy = 0;
      for (let s = 0; s < SUBSTEPS; s++) energy = substep(dt / SUBSTEPS);
      if (hop <= 0 && energy < 2e-4) this.reset();
      return true;
    },
    offset(i, out) {
      out[0] = out[1] = out[2] = 0;
      for (let k = i * 6; k < i * 6 + 6; k++) {
        for (let a = 0; a < 3; a++) out[a] += u[ids[k] * 3 + a] * weights[k];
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
    reset() { u.fill(0); v.fill(0); hop = 0; active = false; }
  };
}
