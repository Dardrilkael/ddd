/**
 * How the breasts change shape with the direction of gravity. The fitting shape
 * is the standing one, so only the change from standing is applied: lying on
 * the back flattens and spreads them. Bending or lying face down carries the
 * outer mass away from the wall as one rounded body and draws in the tissue
 * near the base, keeping the volume. Tuned by eye, not simulated. Offsets are
 * in the fitting frame (Z up, +Y front).
 */
const FLATTEN = 0.35;  // share of the depth lost on the back
const HANG = 0.12;     // share of the depth gained face down
const SPREAD = 0.15;   // widening on the back
const OUTWARD = 0.09;  // drift to the sides on the back, scene units
const SLIDE = 0.12;    // movement along the chest wall per g
const HZ = 3, DAMPING = 0.4;
// A steep change between neighbours turns triangles over, so the fields that
// drive the shape are averaged over the mesh this many times.
const SMOOTHING = 10;

export function createGravityShape({rest, restNormal, slots, excluded, edges}) {
  const info = slots.map(slot => slot.geometry.userData?.bodySurface)
    .find(found => found?.stature && Number.isFinite(found.floorZ));
  /** Least-squares y = a + b x + c z through some vertices: the chest wall around a breast. */
  function fitPlane(ids) {
    const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    for (const i of ids) {
      const row = [1, rest[i * 3], rest[i * 3 + 2]];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) m[r][c] += row[r] * row[c];
        m[r][3] += row[r] * rest[i * 3 + 1];
      }
    }
    for (let p = 0; p < 3; p++) {
      for (let r = 0; r < 3; r++) {
        if (r === p || !m[p][p]) continue;
        const share = m[r][p] / m[p][p];
        for (let c = p; c < 4; c++) m[r][c] -= share * m[p][c];
      }
    }
    const [a, b, c] = m.map((row, k) => row[k] ? row[3] / row[k] : 0);
    return (x, z) => a + b * x + c * z;
  }
  /**
   * Depth change of each point when the chest faces down. The tip moves as a
   * whole (flat profile there, so it cannot sharpen) and the same volume is
   * taken from nearer the base.
   */
  function hanging(breast, standoff) {
    const area = new Map(breast.map(point => [point.index, 0]));
    for (const slot of slots) {
      const index = slot.geometry.index.array;
      for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map(k => slot.base + index[t + k]);
        const share = Math.abs((rest[b * 3] - rest[a * 3]) * (rest[c * 3 + 2] - rest[a * 3 + 2])
          - (rest[c * 3] - rest[a * 3]) * (rest[b * 3 + 2] - rest[a * 3 + 2])) / 6;
        for (const i of [a, b, c]) if (area.has(i)) area.set(i, area.get(i) + share);
      }
    }
    const depth = breast.reduce((most, point) => Math.max(most, standoff[point.index]), 0);
    if (!depth) return;
    const move = t => t * t * (3 - 2 * t), draw = t => t * (1 - t) ** 2;
    let moved = 0, drawn = 0;
    for (const {index} of breast) {
      moved += move(standoff[index] / depth) * area.get(index);
      drawn += draw(standoff[index] / depth) * area.get(index);
    }
    const keep = drawn ? moved / drawn : 0;
    for (const point of breast) {
      const t = standoff[point.index] / depth;
      point.hang = depth * (move(t) - keep * draw(t));
    }
  }
  const points = [];
  const breasts = []; // {side, apex, radius, wall, indices} // {index, weight, side, apex, out, hang}
  if (info) {
    const H = info.stature, radius = 0.072 * H;
    for (const side of [-1, 1]) {
      let apex = null;
      for (let i = 0; i < excluded.length; i++) {
        const x = rest[i * 3] * side / H, height = (rest[i * 3 + 2] - info.floorZ) / H;
        if (excluded[i] || height < 0.68 || height > 0.76 || x < 0.025 || x > 0.085) continue;
        if (!apex || rest[i * 3 + 1] > apex[1]) apex = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
      }
      if (!apex) continue;
      // Distance across the chest, so the wall under the breast is not counted as far.
      const near = [], rim = [];
      for (let i = 0; i < excluded.length; i++) {
        // Front of the trunk only, chosen by position so that folds are not skipped.
        if (excluded[i] || rest[i * 3] * side <= 0 || rest[i * 3 + 1] < apex[1] - 0.85) continue;
        const d = Math.hypot(rest[i * 3] - apex[0], rest[i * 3 + 2] - apex[2]) / radius;
        if (d < 1) near.push([i, d]);
        else if (d < 1.25) rim.push(i);
      }
      const wall = fitPlane(rim);
      breasts.push({side, apex, radius, wall, indices: near.map(([index]) => index)});
      const added = near.map(([index, d]) => ({index, weight: (1 - d ** 3) ** 2, side, apex,
        out: Math.max(0, rest[index * 3 + 1] - wall(rest[index * 3], rest[index * 3 + 2])), hang: 0}));
      points.push(...added);
    }
  }
  const count = excluded.length;
  const offsets = new Float32Array(count * 3);

  const neighbours = Array.from({length: count}, () => []);
  for (let e = 0; e < edges.length; e += 2) {
    neighbours[edges[e]].push(edges[e + 1]);
    neighbours[edges[e + 1]].push(edges[e]);
  }
  /** A per-vertex field from the breast points, averaged into its surroundings. */
  function field(value) {
    let now = new Float32Array(count), next = new Float32Array(count);
    for (const point of points) now[point.index] = value(point, point.index * 3);
    const reach = new Set(points.map(point => point.index));
    for (let pass = 0; pass < SMOOTHING; pass++) {
      if (pass % 4 === 0) for (const i of [...reach]) for (const j of neighbours[i]) if (!excluded[j]) reach.add(j);
      for (const i of reach) {
        let sum = now[i];
        for (const j of neighbours[i]) sum += now[j];
        next[i] = sum / (neighbours[i].length + 1);
      }
      for (const i of reach) now[i] = next[i];
    }
    return now;
  }
  const slide = field(({weight}) => weight);
  const outward = field(({weight, side}) => weight * side);
  const across = field(({weight, apex}, o) => weight * (rest[o] - apex[0]));
  const up = field(({weight, apex}, o) => weight * (rest[o + 2] - apex[2]));
  const flat = field(({weight, out}) => Math.sqrt(weight) * out);
  // The hang is a curve of the standoff, so smooth its input: averaging the
  // result would cancel the filled part against the drawn-in part.
  const standoff = field(({out}) => out);
  for (const side of [-1, 1]) hanging(points.filter(point => point.side === side), standoff);
  const hung = new Float32Array(count);
  for (const {index, hang} of points) hung[index] = hang;
  const reached = [];
  for (let i = 0; i < count; i++) if (slide[i] > 1e-5 || flat[i] > 1e-5 || Math.abs(hung[i]) > 1e-5) reached.push(i);

  // Gravity change in g, eased by a soft spring so the shape settles with a wobble.
  const value = [0, 0, 0], speed = [0, 0, 0], shown = [0, 0, 0];
  let changed = false;

  function shape() {
    const [gx, gy, gz] = value;
    const back = Math.max(0, -gy), front = Math.max(0, gy);
    for (const i of reached) {
      const o = i * 3;
      offsets[o] = SLIDE * gx * slide[i] + OUTWARD * back * outward[i] + SPREAD * back * across[i];
      offsets[o + 1] = HANG * front * hung[i] - FLATTEN * back * flat[i];
      offsets[o + 2] = SLIDE * gz * slide[i] + SPREAD * back * up[i];
    }
  }

  return {
    breasts,
    vertices: points.map(point => point.index),
    offsets,
    /** True after a step that altered the shape; the caller redraws. */
    get changed() { return changed; },
    /** pull: gravity minus standing gravity in the chest's own frame, in g. */
    step(pull, dt) {
      const w = 2 * Math.PI * HZ;
      let difference = 0;
      for (let k = 0; k < 3; k++) {
        speed[k] += ((pull[k] - value[k]) * w * w - 2 * DAMPING * w * speed[k]) * dt;
        value[k] += speed[k] * dt;
        if (Math.abs(pull[k] - value[k]) < 1e-3 && Math.abs(speed[k]) < 1e-2) { value[k] = pull[k]; speed[k] = 0; }
        difference = Math.max(difference, Math.abs(value[k] - shown[k]));
      }
      changed = difference > 2e-3 || (difference > 0 && value.every((v, k) => v === pull[k]));
      if (changed) { shape(); for (let k = 0; k < 3; k++) shown[k] = value[k]; }
    },
    reset() {
      value.fill(0); speed.fill(0); shown.fill(0); offsets.fill(0); changed = false;
    }
  };
}
