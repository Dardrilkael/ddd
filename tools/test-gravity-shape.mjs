import assert from 'node:assert/strict';
import {createGravityShape} from '../src/fabric/gravity-shape.js';

// Two domes on a flat chest wall (Z up, +Y front), then the chest tips forward.
const H = 8, N = 160, SIZE = 2.4, BASE = 0.45, DEPTH = 0.3;
const count = (N + 1) ** 2, rest = new Float32Array(count * 3), index = [];
for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
  const x = (i / N - 0.5) * SIZE, z = 0.72 * H + (j / N - 0.5) * SIZE;
  const d = Math.hypot(Math.abs(x) - 0.055 * H, z - 0.72 * H) / BASE;
  rest.set([x, d < 1 ? DEPTH * (1 - d * d) ** 2 : 0, z], (j * (N + 1) + i) * 3);
  if (i < N && j < N) { const a = j * (N + 1) + i, b = a + N + 1; index.push(a, a + 1, b, a + 1, b + 1, b); }
}
const slots = [{base: 0, count, geometry: {index: {array: index}, userData: {bodySurface: {stature: H, floorZ: 0}}}}];
const shape = createGravityShape({rest, restNormal: new Float32Array(count * 3), slots, excluded: new Uint8Array(count)});

function measure() {
  const p = i => [0, 1, 2].map(k => rest[i * 3 + k] + shape.offsets[i * 3 + k]);
  let volume = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [p(index[t]), p(index[t + 1]), p(index[t + 2])];
    const area = Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / 2;
    volume += area * (a[1] + b[1] + c[1]) / 3;
  }
  // Tip sharpness: how fast the surface falls away around its foremost point.
  let tip = 0;
  for (let i = 0; i < count; i++) if (rest[i * 3] > 0 && p(i)[1] > p(tip)[1]) tip = i;
  const t = p(tip);
  const ring = [-6, 6, -6 * (N + 1), 6 * (N + 1)].map(step => p(tip + step));
  const sharpness = ring.reduce((sum, q) => sum + (t[1] - q[1]) / ((q[0] - t[0]) ** 2 + (q[2] - t[2]) ** 2), 0) / 4;
  return {volume, sharpness, depth: t[1]};
}

const standing = measure();
for (let i = 0; i < 300; i++) shape.step([0, 0.87, 0.5], 1 / 60); // bent 60 degrees
const bent = measure();
const change = {volume: bent.volume / standing.volume - 1, sharpness: bent.sharpness / standing.sharpness,
  depth: bent.depth / standing.depth};
console.log(JSON.stringify(change));
assert.ok(change.depth > 1.04, 'the tissue no longer hangs');
assert.ok(change.sharpness < 1.08, 'the tip becomes pointed: ' + change.sharpness.toFixed(2));
assert.ok(Math.abs(change.volume) < 0.02, 'volume is not kept: ' + change.volume.toFixed(3));
console.log('Gravity shape checks passed.');
