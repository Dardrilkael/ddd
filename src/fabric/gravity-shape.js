/**
 * How the breasts change shape with the direction of gravity. The fitting shape
 * is the standing one, so only the change from standing is applied: lying on
 * the back flattens and spreads them, bending or lying face down lengthens and
 * narrows them. Tuned by eye, not simulated. Offsets are in the
 * fitting frame (Z up, +Y front).
 */
const FLATTEN = 0.35;  // share of the depth lost on the back
const HANG = 0.25;     // share of the depth gained face down
const SPREAD = 0.15;   // widening on the back, narrowing face down
const OUTWARD = 0.09;  // drift to the sides on the back, scene units
const SLIDE = 0.12;    // movement along the chest wall per g
const HZ = 3, DAMPING = 0.4;

export function createGravityShape({rest, restNormal, slots, excluded}) {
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
  const points = []; // {index, weight, side, apex, out}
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
      for (const [index, d] of near) {
        const out = Math.max(0, rest[index * 3 + 1] - wall(rest[index * 3], rest[index * 3 + 2]));
        points.push({index, weight: (1 - d ** 3) ** 2, side, apex, out});
      }
    }
  }
  const count = excluded.length;
  const offsets = new Float32Array(count * 3);

  // Gravity change in g, eased by a soft spring so the shape settles with a wobble.
  const value = [0, 0, 0], speed = [0, 0, 0], shown = [0, 0, 0];
  let changed = false;

  function shape() {
    const [gx, gy, gz] = value;
    const back = Math.max(0, -gy), front = Math.max(0, gy);
    for (const {index, weight, side, apex, out} of points) {
      const o = index * 3;
      offsets[o] = weight * (SLIDE * gx + side * OUTWARD * back)
        + weight * (-SPREAD * gy) * (rest[o] - apex[0]);
      // Depth changes with how far the surface stands off the wall, so it cannot cave in.
      offsets[o + 1] = Math.sqrt(weight) * out * (HANG * front - FLATTEN * back);
      offsets[o + 2] = weight * SLIDE * gz + weight * (-SPREAD * gy) * (rest[o + 2] - apex[2]);
    }
  }

  return {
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
