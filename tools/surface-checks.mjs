/** Geometry checks shared by the upper-body tests. */

/** Triangle pairs without a shared vertex where an edge of one crosses the other. */
export function findSelfIntersections(position, index, cell = 0.06) {
  const P = i => [position.getX(i), position.getY(i), position.getZ(i)];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const crosses = (p, q, [a, b, c]) => {
    const d = sub(q, p), e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-14) return false;
    const s = sub(p, a), u = dot(s, h) / det, r = cross(s, e1);
    const v = dot(d, r) / det, t = dot(e2, r) / det, eps = 1e-6;
    return u > eps && v > eps && u + v < 1 - eps && t > eps && t < 1 - eps;
  };
  const triangles = [], grid = new Map(), tested = new Set(), hits = [];
  for (let i = 0; i < index.length; i += 3) {
    const ids = [index[i], index[i + 1], index[i + 2]];
    const points = ids.map(P);
    const n = triangles.push({ids, points}) - 1;
    const lo = [0, 1, 2].map(k => Math.floor(Math.min(...points.map(p => p[k])) / cell));
    const hi = [0, 1, 2].map(k => Math.floor(Math.max(...points.map(p => p[k])) / cell));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const key = x + ',' + y + ',' + z;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(n);
    }
  }
  for (const bucket of grid.values()) {
    for (let i = 0; i < bucket.length; i++) for (let j = i + 1; j < bucket.length; j++) {
      const key = bucket[i] * triangles.length + bucket[j];
      if (tested.has(key)) continue;
      tested.add(key);
      const a = triangles[bucket[i]], b = triangles[bucket[j]];
      if (a.ids.some(v => b.ids.includes(v))) continue;
      const hit = [[a, b], [b, a]].some(([s, t]) =>
        [0, 1, 2].some(k => crosses(s.points[k], s.points[(k + 1) % 3], t.points)));
      if (hit) hits.push([a.points[0], bucket[i], bucket[j]]);
    }
  }
  return hits;
}
