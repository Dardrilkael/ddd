/**
 * A tetrahedral volume shaped like one breast, for tet-tissue.js. The back face
 * lies on the chest wall and is fixed there, as is the rim where the breast
 * meets the chest; everything else is free, so it can settle under its weight.
 */
const CELLS = 7, LAYERS = 3;
const BEHIND = 0.04; // the fixed base sits this far behind the wall, scene units

/** breast: {apex, radius, wall(x, z), indices} from the gravity shape. */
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
