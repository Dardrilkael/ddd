/**
 * A tetrahedral volume shaped like one breast, for tet-tissue.js. The back face
 * lies on the chest wall and is fixed there, as is the rim where the breast
 * meets the chest; everything else is free, so it can settle under its weight.
 */
const CELLS = 7, LAYERS = 3;
const BEHIND = 0.04; // the fixed base sits this far behind the wall, scene units

/** Least-squares y = a + b x + c z through some vertices: the chest wall around a breast. */
function fitPlane(rest, ids) {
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
 * The two breasts on the rest surface (Z up, +Y front): the most forward point
 * of each side of the chest, the vertices around it and the wall behind them.
 */
export function findBreasts(rest, {stature: H, floorZ}, excluded) {
  const breasts = [], radius = 0.072 * H;
  for (const side of [-1, 1]) {
    let apex = null;
    for (let i = 0; i < excluded.length; i++) {
      const x = rest[i * 3] * side / H, height = (rest[i * 3 + 2] - floorZ) / H;
      if (excluded[i] || height < 0.68 || height > 0.76 || x < 0.025 || x > 0.085) continue;
      if (!apex || rest[i * 3 + 1] > apex[1]) apex = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]];
    }
    if (!apex) continue;
    // Distance across the chest, so the wall under the breast is not counted as far.
    const indices = [], rim = [];
    for (let i = 0; i < excluded.length; i++) {
      // Front of the trunk only, chosen by position so that folds are not skipped.
      if (excluded[i] || rest[i * 3] * side <= 0 || rest[i * 3 + 1] < apex[1] - 0.85) continue;
      const d = Math.hypot(rest[i * 3] - apex[0], rest[i * 3 + 2] - apex[2]) / radius;
      if (d < 1) indices.push(i);
      else if (d < 1.25) rim.push(i);
    }
    breasts.push({apex, radius, wall: fitPlane(rest, rim), indices});
  }
  return breasts;
}

/** breast: one entry of findBreasts(). */
export function breastVolume(rest, {apex, radius, wall, indices}) {
  const x0 = apex[0] - radius, z0 = apex[2] - radius, size = radius * 2;
  /** Height of the skin at (x, z), from the few vertices nearest to it. */
  function skin(x, z) {
    let sum = 0, total = 0;
    for (const n of indices) {
      const d = (rest[n * 3] - x) ** 2 + (rest[n * 3 + 2] - z) ** 2;
      const w = 1 / (d + 4e-4) ** 2;
      sum += w * rest[n * 3 + 1]; total += w;
    }
    return sum / total;
  }
  const at = (i, j) => [x0 + i / CELLS * size, z0 + j / CELLS * size];
  return {
    wraps: false, nu: CELLS, nv: CELLS, nw: LAYERS,
    coords: n => [(rest[n * 3] - x0) / size * CELLS, (rest[n * 3 + 2] - z0) / size * CELLS],
    column(i, j) {
      const [x, z] = at(i, j);
      const front = skin(x, z), back = Math.min(wall(x, z), front - 0.06) - BEHIND;
      return k => [x, back + (front - back) * k / LAYERS, z];
    },
    held(i, j) {
      const [x, z] = at(i, j);
      return Math.hypot(x - apex[0], z - apex[2]) > radius * 0.95;
    }
  };
}
