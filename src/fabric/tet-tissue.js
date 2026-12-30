// Prototype: the abdomen as a layer of tetrahedra, solved with XPBD and the
// Neo-Hookean constraint pair of Macklin and Muller (2021), shifted so both
// are zero at rest and an untouched patch cannot creep. The inner face and
// the rim are fixed to the body; skin vertices follow the tetrahedron they sit in.
const NU = 8, NV = 7, NW = 2, DEPTH = 0.18, SUBSTEPS = 5;
const MU = 670, LAMBDA = 20 * MU, DENSITY = 11, DRAG = 6; // units: 4.5 per metre
const sub = (p, a, b) => [p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** rest: xyz of all skin vertices; indices: the abdomen ones; front: -1 or 1 along Y. */
export function createTetTissue(rest, indices, front) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const i of indices) {
    x0 = Math.min(x0, rest[i * 3]); x1 = Math.max(x1, rest[i * 3]);
    z0 = Math.min(z0, rest[i * 3 + 2]); z1 = Math.max(z1, rest[i * 3 + 2]);
  }
  const du = (x1 - x0) / NU, dv = (z1 - z0) / NV;
  const id = (i, j, k) => (k * (NV + 1) + j) * (NU + 1) + i;
  const count = id(NU, NV, NW) + 1;
  const home = new Float64Array(count * 3), free = new Uint8Array(count);
  for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
    const x = x0 + i * du, z = z0 + j * dv;
    let near = Infinity, height = 0;
    for (const n of indices) {
      const d = (rest[n * 3] - x) ** 2 + (rest[n * 3 + 2] - z) ** 2;
      if (d < near) { near = d; height = rest[n * 3 + 1]; }
    }
    for (let k = 0; k <= NW; k++) {
      home.set([x, height - front * DEPTH * (1 - k / NW), z], id(i, j, k) * 3);
      free[id(i, j, k)] = k > 0 && i > 0 && i < NU && j > 0 && j < NV ? 1 : 0;
    }
  }
  const tets = [], mass = new Float64Array(count);
  const order = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (let k = 0; k < NW; k++) for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) {
    for (const axes of order) {
      const c = [i, j, k], n = [id(...c)];
      for (const axis of axes) { c[axis]++; n.push(id(...c)); }
      const edges = () => [1, 2, 3].map(v => sub(home, n[v] * 3, n[0] * 3));
      let [a, b, d] = edges();
      if (dot(a, cross(b, d)) < 0) { [n[2], n[3]] = [n[3], n[2]]; [a, b, d] = edges(); }
      const det = dot(a, cross(b, d));
      if (det < 1e-10) continue;
      const inverse = [cross(b, d), cross(d, a), cross(a, b)].map(row => row.map(v => v / det));
      tets.push({n, inverse, volume: det / 6});
      for (const v of n) mass[v] += DENSITY * det / 24;
    }
  }
  const inv = Float64Array.from(mass, (m, i) => free[i] && m ? 1 / m : 0);
  const position = home.slice(), previous = home.slice(), velocity = new Float64Array(count * 3);

  // Tie each skin vertex to the tetrahedron that contains it (or nearly does).
  const skin = [...indices].map(index => {
    let best = null;
    for (const t of tets) {
      const p = [0, 1, 2].map(k => rest[index * 3 + k] - home[t.n[0] * 3 + k]);
      const b = t.inverse.map(row => dot(row, p));
      const w = [1 - b[0] - b[1] - b[2], ...b], inside = Math.min(...w);
      if (!best || inside > best.inside) best = {index, n: t.n, w, inside};
    }
    const u = (rest[index * 3] - x0) / (x1 - x0), v = (rest[index * 3 + 2] - z0) / (z1 - z0);
    const s = Math.max(0, Math.min(1, Math.min(u, 1 - u, v, 1 - v) / 0.2));
    best.blend = s * s * (3 - 2 * s);
    return best;
  });

  function solve(t, gradients, value, compliance, h) {
    const first = [0, 1, 2].map(k => -gradients[0][k] - gradients[1][k] - gradients[2][k]);
    const all = [first, ...gradients];
    let sum = compliance / (t.volume * h * h);
    for (let v = 0; v < 4; v++) sum += inv[t.n[v]] * dot(all[v], all[v]);
    const lambda = -value / sum;
    for (let v = 0; v < 4; v++) {
      for (let k = 0; k < 3; k++) position[t.n[v] * 3 + k] += inv[t.n[v]] * lambda * all[v][k];
    }
  }
  // Columns of the deformation gradient F.
  function deformation(t) {
    const e = [1, 2, 3].map(v => sub(position, t.n[v] * 3, t.n[0] * 3));
    return [0, 1, 2].map(c => [0, 1, 2].map(r =>
      e[0][r] * t.inverse[0][c] + e[1][r] * t.inverse[1][c] + e[2][r] * t.inverse[2][c]));
  }
  // dC/dF (as columns) to the gradients of nodes 1..3.
  const spread = (t, P) => t.inverse.map(row => [0, 1, 2].map(r =>
    P[0][r] * row[0] + P[1][r] * row[1] + P[2][r] * row[2]));

  /** accel: inertial acceleration; presses: {center, direction, radius, depth}. */
  function step(dt, accel = [0, 0, 0], presses = []) {
    const h = dt / SUBSTEPS, keep = Math.max(0, 1 - DRAG * h);
    for (let s = 0; s < SUBSTEPS; s++) {
      for (let i = 0; i < count; i++) if (inv[i]) for (let k = 0; k < 3; k++) {
        const o = i * 3 + k;
        previous[o] = position[o];
        velocity[o] = (velocity[o] + accel[k] * h) * keep;
        position[o] += velocity[o] * h;
      }
      for (const t of tets) {
        let F = deformation(t);
        const norm = Math.sqrt(dot(F[0], F[0]) + dot(F[1], F[1]) + dot(F[2], F[2]));
        if (norm > 1e-6) solve(t, spread(t, F.map(c => c.map(v => v / norm))), norm - Math.sqrt(3), 1 / MU, h);
        F = deformation(t);
        const P = [cross(F[1], F[2]), cross(F[2], F[0]), cross(F[0], F[1])];
        solve(t, spread(t, P), dot(F[0], P[0]) - 1, 1 / LAMBDA, h);
      }
      // A fingertip pushes the outer nodes under it in.
      for (const press of presses) for (let i = id(0, 0, NW); i < count; i++) {
        if (!inv[i]) continue;
        const d = Math.hypot(home[i * 3] - press.center.x, home[i * 3 + 1] - press.center.y,
          home[i * 3 + 2] - press.center.z) / (press.radius * 2);
        if (d >= 1) continue;
        const goal = press.depth * (1 - d * d) ** 2;
        const along = ['x', 'y', 'z'].reduce((sum, a, k) =>
          sum + (position[i * 3 + k] - home[i * 3 + k]) * press.direction[a], 0);
        if (along < goal) ['x', 'y', 'z'].forEach((a, k) => {
          position[i * 3 + k] += (goal - along) * press.direction[a] * 0.5;
        });
      }
      for (let o = 0; o < count * 3; o++) if (inv[o / 3 | 0]) velocity[o] = (position[o] - previous[o]) / h;
    }
  }
  return {
    step, skin, home, position,
    /** Displacement of one tied skin vertex along axis k. */
    offset: (v, k) => v.w.reduce((sum, w, i) => sum + w * (position[v.n[i] * 3 + k] - home[v.n[i] * 3 + k]), 0),
    volume: () => tets.reduce((sum, t) => {
      const [a, b, c] = [1, 2, 3].map(v => sub(position, t.n[v] * 3, t.n[0] * 3));
      return sum + dot(a, cross(b, c)) / 6;
    }, 0),
    /** Change the velocity of every free node, as when the skeleton starts or stops. */
    kick(change) {
      for (let i = 0; i < count; i++) if (inv[i]) for (let k = 0; k < 3; k++) velocity[i * 3 + k] += change[k];
    },
    reset() { position.set(home); velocity.fill(0); }
  };
}
