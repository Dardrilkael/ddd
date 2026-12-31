// Volume layer under the skin: tetrahedra solved with XPBD and the Neo-Hookean
// constraint pair of Macklin and Muller (2021), shifted so both are zero at rest
// and an untouched patch cannot creep. The inner face and the rim are fixed to
// the body; skin vertices follow the outer face. A patch is a flat
// slab facing the front or back, or a sleeve around a limb axis.
const SUBSTEPS = 4, DENSITY = 11; // units: 4.5 per metre
const SPLITS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

/** Grid points under a slab facing +y (front = 1) or -y (front = -1). */
function slabShape(rest, indices, {front, nu, nv, nw, depth}) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const i of indices) {
    x0 = Math.min(x0, rest[i * 3]); x1 = Math.max(x1, rest[i * 3]);
    z0 = Math.min(z0, rest[i * 3 + 2]); z1 = Math.max(z1, rest[i * 3 + 2]);
  }
  return {
    wraps: false,
    /** Grid cell coordinates of a skin vertex. */
    coords: n => [(rest[n * 3] - x0) / (x1 - x0 || 1) * nu, (rest[n * 3 + 2] - z0) / (z1 - z0 || 1) * nv],
    column(i, j) {
      const x = x0 + i * (x1 - x0) / nu, z = z0 + j * (z1 - z0) / nv;
      let near = Infinity, y = 0;
      for (const n of indices) {
        const d = (rest[n * 3] - x) ** 2 + (rest[n * 3 + 2] - z) ** 2;
        if (d < near) { near = d; y = rest[n * 3 + 1]; }
      }
      return k => [x, y - front * depth * (1 - k / nw), z];
    }
  };
}

/** Grid points in a sleeve around the axis from and to. */
function sleeveShape(rest, indices, {from, to, nu, nv, nw, depth}) {
  const axis = [0, 1, 2].map(k => to[k] - from[k]), length = Math.hypot(...axis);
  const along = axis.map(v => v / length);
  // Two directions square to the axis.
  const seed = Math.abs(along[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = v => v.map(x => x / Math.hypot(...v));
  const side = unit(cross(along, seed)), up = cross(along, side);
  const around = indices.map(n => {
    const p = [0, 1, 2].map(k => rest[n * 3 + k] - from[k]);
    const t = p[0] * along[0] + p[1] * along[1] + p[2] * along[2];
    const a = p[0] * side[0] + p[1] * side[1] + p[2] * side[2];
    const b = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
    return {t, angle: Math.atan2(b, a), radius: Math.hypot(a, b)};
  });
  return {
    wraps: true,
    coords: (n, s) => [(around[s].angle + Math.PI) / (2 * Math.PI) * nu, around[s].t / length * nv],
    column(i, j) {
      const angle = i / nu * 2 * Math.PI - Math.PI, t = j / nv * length;
      let near = Infinity, radius = depth;
      for (const p of around) {
        const turn = Math.atan2(Math.sin(p.angle - angle), Math.cos(p.angle - angle));
        const d = (p.t - t) ** 2 + (turn * p.radius) ** 2;
        if (d < near) { near = d; radius = p.radius; }
      }
      return k => {
        const r = radius - Math.min(depth, radius * 0.6) * (1 - k / nw);
        return [0, 1, 2].map(c => from[c] + along[c] * t + r * (Math.cos(angle) * side[c] + Math.sin(angle) * up[c]));
      };
    }
  };
}

/**
 * rest: xyz of all skin vertices; indices: the ones this patch moves.
 * options: {front} for a slab or {from, to} for a sleeve, with nu, nv, nw
 * (cells), depth, mu (shear stiffness) and drag.
 */
export function createTetTissue(rest, indices, options) {
  const {mu, drag, stiffVolume = 20, shell = 1, substeps = SUBSTEPS} = options, lambda = stiffVolume * mu;
  // A ready-made shape brings its own grid size.
  const shape = options.shape ?? (options.from ? sleeveShape(rest, indices, options) : slabShape(rest, indices, options));
  const {nu, nv, nw} = options.shape ?? options;
  const columns = shape.wraps ? nu : nu + 1;
  const id = (i, j, k) => (k * (nv + 1) + j) * columns + (shape.wraps ? i % nu : i);
  const count = columns * (nv + 1) * (nw + 1);
  const home = new Float64Array(count * 3), free = new Uint8Array(count);
  for (let j = 0; j <= nv; j++) for (let i = 0; i < columns; i++) {
    const at = shape.column(i, j);
    for (let k = 0; k <= nw; k++) {
      home.set(at(k), id(i, j, k) * 3);
      free[id(i, j, k)] = k > 0 && j > 0 && j < nv && (shape.wraps || (i > 0 && i < nu)) && !shape.held?.(i, j) ? 1 : 0;
    }
  }

  const nodes = [], inverses = [], volumes = [], firmness = [], mass = new Float64Array(count);
  const edge = (p, a, b, k) => p[b * 3 + k] - p[a * 3 + k];
  for (let k = 0; k < nw; k++) for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    for (const axes of SPLITS) {
      const c = [i, j, k], n = [id(...c)];
      for (const axis of axes) { c[axis]++; n.push(id(...c)); }
      let m = [1, 2, 3].map(v => [0, 1, 2].map(x => edge(home, n[0], n[v], x)));
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      let det = m[0].reduce((sum, v, x) => sum + v * cross(m[1], m[2])[x], 0);
      if (det < 0) { [n[2], n[3]] = [n[3], n[2]]; m = [m[0], m[2], m[1]]; det = -det; }
      if (det < 1e-9) continue;
      nodes.push(...n);
      for (const row of [cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1])]) inverses.push(...row.map(v => v / det));
      volumes.push(det / 6);
      // The outermost layer of cells can be firmer, like skin over softer tissue.
      firmness.push(k === nw - 1 ? shell : 1);
      for (const v of n) mass[v] += DENSITY * det / 24;
    }
  }
  const tets = Int32Array.from(nodes), inverse = Float64Array.from(inverses), volume = Float64Array.from(volumes);
  const inv = Float64Array.from(mass, (m, i) => free[i] && m ? 1 / m : 0);
  const position = home.slice(), previous = home.slice(), velocity = new Float64Array(count * 3);

  // Skin takes the motion of the outer face, interpolated across its cells, so
  // that neighbouring vertices can never jump apart.
  const vertices = Int32Array.from(indices);
  const bind = new Int32Array(vertices.length * 4), weight = new Float64Array(vertices.length * 4);
  vertices.forEach((index, s) => {
    const [u, v] = shape.coords(index, s);
    const i = Math.max(0, Math.min(nu - 1, Math.floor(u))), j = Math.max(0, Math.min(nv - 1, Math.floor(v)));
    const a = Math.max(0, Math.min(1, u - i)), b = Math.max(0, Math.min(1, v - j));
    bind.set([id(i, j, nw), id(i + 1, j, nw), id(i, j + 1, nw), id(i + 1, j + 1, nw)], s * 4);
    weight.set([(1 - a) * (1 - b), a * (1 - b), (1 - a) * b, a * b], s * 4);
  });

  // Forces from outside the volume (fascia, internal tissue) reach a node
  // through the skin vertices tied to it, averaged over those ties.
  const load = new Float64Array(count), pushed = new Float64Array(count * 3);
  for (let t = 0; t < bind.length; t++) load[bind[t]] += weight[t];

  const F = new Float64Array(9), dF = new Float64Array(9), grad = new Float64Array(12);
  /** F[c * 3 + r]: deformation gradient of tetrahedron t, column c. */
  function deformation(t) {
    const a = tets[t * 4] * 3, b = tets[t * 4 + 1] * 3, c = tets[t * 4 + 2] * 3, d = tets[t * 4 + 3] * 3;
    for (let r = 0; r < 3; r++) {
      const e = position[b + r] - position[a + r], f = position[c + r] - position[a + r], g = position[d + r] - position[a + r];
      for (let col = 0; col < 3; col++) F[col * 3 + r] = e * inverse[t * 9 + col] + f * inverse[t * 9 + 3 + col] + g * inverse[t * 9 + 6 + col];
    }
  }
  /** Project one constraint; dF holds dC/dF. */
  function solve(t, value, compliance, h) {
    for (let r = 0; r < 3; r++) {
      let first = 0;
      for (let m = 0; m < 3; m++) {
        const g = dF[r] * inverse[t * 9 + m * 3] + dF[3 + r] * inverse[t * 9 + m * 3 + 1] + dF[6 + r] * inverse[t * 9 + m * 3 + 2];
        grad[3 + m * 3 + r] = g;
        first -= g;
      }
      grad[r] = first;
    }
    let sum = compliance / (volume[t] * h * h);
    for (let v = 0; v < 4; v++) {
      sum += inv[tets[t * 4 + v]] * (grad[v * 3] ** 2 + grad[v * 3 + 1] ** 2 + grad[v * 3 + 2] ** 2);
    }
    const step = -value / sum;
    for (let v = 0; v < 4; v++) {
      const n = tets[t * 4 + v], w = inv[n] * step;
      position[n * 3] += w * grad[v * 3]; position[n * 3 + 1] += w * grad[v * 3 + 1]; position[n * 3 + 2] += w * grad[v * 3 + 2];
    }
  }

  let speed = 0, strain = 0; // fastest node, and farthest from its place
  /** accel: standing acceleration; presses: {center, direction, radius, depth}. */
  function step(dt, accel = [0, 0, 0], presses = []) {
    const h = dt / substeps, keep = Math.max(0, 1 - drag * h);
    for (let s = 0; s < substeps; s++) {
      for (let i = 0; i < count; i++) if (inv[i]) for (let k = 0; k < 3; k++) {
        const o = i * 3 + k;
        previous[o] = position[o];
        velocity[o] = (velocity[o] + accel[k] * h) * keep;
        position[o] += velocity[o] * h;
      }
      for (let t = 0; t < volume.length; t++) {
        deformation(t);
        let norm = 0;
        for (let k = 0; k < 9; k++) norm += F[k] * F[k];
        norm = Math.sqrt(norm);
        if (norm > 1e-6) {
          for (let k = 0; k < 9; k++) dF[k] = F[k] / norm;
          solve(t, norm - Math.sqrt(3), 1 / (mu * firmness[t]), h);
          deformation(t);
        }
        for (let c = 0; c < 3; c++) {
          const a = (c + 1) % 3 * 3, b = (c + 2) % 3 * 3;
          dF[c * 3] = F[a + 1] * F[b + 2] - F[a + 2] * F[b + 1];
          dF[c * 3 + 1] = F[a + 2] * F[b] - F[a] * F[b + 2];
          dF[c * 3 + 2] = F[a] * F[b + 1] - F[a + 1] * F[b];
        }
        solve(t, F[0] * dF[0] + F[1] * dF[1] + F[2] * dF[2] - 1, 1 / lambda, h);
      }
      // A fingertip pushes the free nodes near it in.
      for (const press of presses) for (let i = 0; i < count; i++) {
        if (!inv[i]) continue;
        const o = i * 3, c = press.center, n = press.direction;
        const d = Math.hypot(home[o] - c.x, home[o + 1] - c.y, home[o + 2] - c.z) / (press.radius * 2);
        if (d >= 1) continue;
        const short = press.depth * (1 - d * d) ** 2
          - ((position[o] - home[o]) * n.x + (position[o + 1] - home[o + 1]) * n.y + (position[o + 2] - home[o + 2]) * n.z);
        if (short <= 0) continue;
        position[o] += short * n.x * 0.5; position[o + 1] += short * n.y * 0.5; position[o + 2] += short * n.z * 0.5;
      }
      speed = strain = 0;
      for (let i = 0; i < count; i++) if (inv[i]) for (let o = i * 3; o < i * 3 + 3; o++) {
        velocity[o] = (position[o] - previous[o]) / h;
        strain = Math.max(strain, Math.abs(position[o] - home[o]));
        speed = Math.max(speed, Math.abs(velocity[o]));
      }
    }
  }

  return {
    step, vertices, home, position,
    /** True at rest: slow alone would also match the turning point of a swing. */
    get quiet() { return speed < 2e-3 && strain < 5e-4; },
    /** Displacement of the s-th tied skin vertex, written to out. */
    offset(s, out) {
      out[0] = out[1] = out[2] = 0;
      for (let v = 0; v < 4; v++) {
        const n = bind[s * 4 + v] * 3, w = weight[s * 4 + v];
        out[0] += w * (position[n] - home[n]);
        out[1] += w * (position[n + 1] - home[n + 1]);
        out[2] += w * (position[n + 2] - home[n + 2]);
      }
      return out;
    },
    /** Velocity of the s-th tied skin vertex, written to out. */
    velocityAt(s, out) {
      out[0] = out[1] = out[2] = 0;
      for (let v = 0; v < 4; v++) {
        const n = bind[s * 4 + v] * 3, w = weight[s * 4 + v];
        for (let k = 0; k < 3; k++) out[k] += w * velocity[n + k];
      }
      return out;
    },
    /** Queue a velocity change felt at the s-th tied skin vertex. */
    push(s, x, y, z) {
      for (let v = 0; v < 4; v++) {
        const n = bind[s * 4 + v], w = weight[s * 4 + v];
        pushed[n * 3] += w * x; pushed[n * 3 + 1] += w * y; pushed[n * 3 + 2] += w * z;
      }
    },
    /** Apply the queued changes to the free nodes; the fixed ones are anchors. */
    commit() {
      for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) {
        const o = i * 3 + k;
        if (inv[i] && load[i] && pushed[o]) {
          velocity[o] += pushed[o] / load[i];
          speed = Math.max(speed, Math.abs(velocity[o]));
        }
        pushed[o] = 0;
      }
    },
    volume() {
      let total = 0;
      for (let t = 0; t < volume.length; t++) {
        deformation(t);
        total += volume[t] * (F[0] * (F[4] * F[8] - F[5] * F[7]) - F[1] * (F[3] * F[8] - F[5] * F[6]) + F[2] * (F[3] * F[7] - F[4] * F[6]));
      }
      return total;
    },
    /** Change the velocity of every free node, as when the skeleton starts or stops. */
    kick(change) {
      for (let i = 0; i < count; i++) if (inv[i]) for (let k = 0; k < 3; k++) velocity[i * 3 + k] += change[k];
    },
    reset() { position.set(home); velocity.fill(0); speed = strain = 0; }
  };
}
