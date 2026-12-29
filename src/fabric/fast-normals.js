/**
 * Same result as BufferGeometry.computeVertexNormals for indexed geometry with
 * plain Float32 attributes, without a method call per vertex read. Anything
 * else falls back to three.js.
 */
export function computeNormals(geometry) {
  const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  const index = geometry.index;
  if (!index || !normal || position.isInterleavedBufferAttribute || position.itemSize !== 3
      || !(position.array instanceof Float32Array) || !(normal.array instanceof Float32Array)) {
    geometry.computeVertexNormals();
    return;
  }
  const p = position.array, n = normal.array, faces = index.array;
  n.fill(0);
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f] * 3, b = faces[f + 1] * 3, c = faces[f + 2] * 3;
    const cx = p[c] - p[b], cy = p[c + 1] - p[b + 1], cz = p[c + 2] - p[b + 2];
    const ax = p[a] - p[b], ay = p[a + 1] - p[b + 1], az = p[a + 2] - p[b + 2];
    const x = cy * az - cz * ay, y = cz * ax - cx * az, z = cx * ay - cy * ax;
    n[a] += x; n[a + 1] += y; n[a + 2] += z;
    n[b] += x; n[b + 1] += y; n[b + 2] += z;
    n[c] += x; n[c + 1] += y; n[c + 2] += z;
  }
  for (let i = 0; i < n.length; i += 3) {
    const length = Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]) || 1;
    n[i] /= length; n[i + 1] /= length; n[i + 2] /= length;
  }
  normal.needsUpdate = true;
}
