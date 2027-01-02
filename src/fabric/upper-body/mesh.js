/** Minimal indexed-surface builder: lofts grow from existing boundary loops. */
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const mix = (a, b, t) => add(a, scale(sub(b, a), t));
export const length = a => Math.hypot(a[0], a[1], a[2]);
export const normalize = a => scale(a, 1 / (length(a) || 1));
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const smooth = t => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };
export const hermite = (p0, m0, p1, m1, t) => {
  const t2 = t * t, t3 = t2 * t;
  return add(add(scale(p0, 2 * t3 - 3 * t2 + 1), scale(m0, t3 - 2 * t2 + t)),
    add(scale(p1, -2 * t3 + 3 * t2), scale(m1, t3 - t2)));
};

export function createBuilder() {
  const points = [];
  const faces = [];
  const vertex = p => points.push(p) - 1;
  // Outward winding: the face traverses a -> b along the loop, d/e are the next row.
  const quad = (a, b, d, e) => faces.push([a, b, d], [a, d, e]);
  /** Extrude a closed loop through `count` rows; point(row, j) positions row >= 1. */
  function loft(loop, count, point, keep = () => true) {
    const rows = [loop];
    for (let r = 1; r <= count; r++) rows.push(loop.map((_, j) => vertex(point(r, j))));
    for (let r = 0; r < count; r++) {
      for (let j = 0; j < loop.length; j++) {
        const k = (j + 1) % loop.length;
        if (keep(r, j)) quad(rows[r][j], rows[r][k], rows[r + 1][k], rows[r + 1][j]);
      }
    }
    return rows;
  }
  /** Close a loop with a single pole vertex. */
  function close(loop, pole) {
    const tip = vertex(pole);
    loop.forEach((a, j) => faces.push([a, loop[(j + 1) % loop.length], tip]));
  }
  return {points, faces, vertex, quad, loft, close};
}

/**
 * Boundary of a hole, ordered so that faces lofted from it are wound consistently
 * with the surrounding surface.
 */
export function holeLoop(faces, candidates) {
  const directed = new Set();
  // A directed edge as one number, which is far cheaper than a string key.
  const SPAN = 2 ** 24, edge = (a, b) => a * SPAN + b;
  for (const [a, b, c] of faces) directed.add(edge(a, b)).add(edge(b, c)).add(edge(c, a));
  const next = new Map();
  for (const key of directed) {
    const a = Math.floor(key / SPAN), b = key % SPAN;
    if (candidates.has(a) && candidates.has(b) && !directed.has(edge(b, a))) next.set(b, a);
  }
  const start = next.keys().next().value;
  const loop = [start];
  for (let v = next.get(start); v !== start; v = next.get(v)) {
    if (v === undefined || loop.length > next.size) throw new Error('Hole boundary is not a single loop.');
    loop.push(v);
  }
  if (loop.length !== next.size) throw new Error('Hole boundary is not a single loop.');
  return loop;
}
