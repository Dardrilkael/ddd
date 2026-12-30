import assert from 'node:assert/strict';
import {solveNeoHookeanXPBD} from '../src/fabric/xpbd-neo-hookean.js';
import {createBodyDynamics} from '../src/fabric/body-dynamics.js';

function solvePair(initialLength, dt = 1 / 60) {
  const home = new Float64Array([0, 0, 0, 1, 0, 0]);
  const displacement = new Float64Array([0, 0, 0, initialLength - 1, 0, 0]);
  const links = [0, 1, 1, 1];
  const inverseMass = new Float64Array([1, 1]);
  const strain = solveNeoHookeanXPBD(
    displacement, home, links, [], inverseMass, dt, 0.6, 8,
    new Float64Array(1), new Float64Array(0)
  );
  return {displacement, strain};
}

function triangleStrain(home, displacement) {
  const point = index => {
    const o = index * 3;
    return [home[o] + displacement[o], home[o + 1] + displacement[o + 1], home[o + 2] + displacement[o + 2]];
  };
  const a = point(0), b = point(1), c = point(2);
  const length = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const edgeStrain = Math.max(
    Math.abs(Math.log(length(a, b))),
    Math.abs(Math.log(length(b, c) / Math.SQRT2)),
    Math.abs(Math.log(length(c, a)))
  );
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross = [
    ab[1] * ac[2] - ab[2] * ac[1],
    ab[2] * ac[0] - ab[0] * ac[2],
    ab[0] * ac[1] - ab[1] * ac[0]
  ];
  const area = 0.5 * Math.hypot(...cross);
  return {edge: edgeStrain, area: Math.abs(Math.log(area / 0.5)), max: Math.max(edgeStrain, Math.abs(Math.log(area / 0.5)))};
}

const stretched = solvePair(1.4);
assert.ok(Math.abs(stretched.displacement[3]) < 0.32, 'XPBD meaningfully reduces tensile strain');
const compressed = solvePair(0.55);
assert.ok(compressed.displacement[3] > -0.35, 'XPBD meaningfully resists severe compression without inversion');
assert.ok(Number.isFinite(stretched.strain) && Number.isFinite(compressed.strain));
const stable = solvePair(1.4, 1 / 30);
assert.ok([...stable.displacement].every(Number.isFinite), 'larger time step remains finite');
const rest = solvePair(1);
assert.ok(Math.abs(rest.displacement[3]) < 1e-8, 'rest state remains unchanged');

// A sheared and dilated triangle must recover both edge and areal strain.
// This is the regression that the former edge-only one-dimensional test missed.
const triangleHome = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const triangleDisplacement = new Float64Array([
  0, 0, 0,
  0.3, 0.2, 0.1,
  0.25, 0.35, -0.08
]);
const triangleLinks = [
  0, 1, 1, 1,
  1, 2, Math.SQRT2, 1,
  0, 2, 1, 1
];
const triangleFaces = [0, 1, 2, 0.5, 1];
const triangleMass = new Float64Array([1, 1, 1]);
const before = triangleStrain(triangleHome, triangleDisplacement);
const measured = solveNeoHookeanXPBD(
  triangleDisplacement, triangleHome, triangleLinks, triangleFaces, triangleMass,
  1 / 60, 0.6, 10, new Float64Array(3), new Float64Array(1)
);
const after = triangleStrain(triangleHome, triangleDisplacement);
assert.ok(after.edge < before.edge * 0.35,
  'Shear/stretch correction must noticeably reduce edge strain: ' + JSON.stringify({before, after}));
assert.ok(after.area < before.area * 0.4,
  'Areal constraint must noticeably reduce surface-area strain: ' + JSON.stringify({before, after}));
assert.ok(Number.isFinite(measured));

// The production coarse-particle path must build actual area constraints from
// skin faces and produce finite, visible offsets after a local impulse.
const rows = Array.from({length: 9}, () => new Set());
const faces = [];
const columns = 3;
const restPositions = new Float64Array(9 * 3);
for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
  const id = y * columns + x, o = id * 3;
  restPositions[o] = x * 0.12;
  restPositions[o + 1] = y * 0.12;
  restPositions[o + 2] = 0.008 * x * y;
}
const addFace = (a, b, c) => {
  faces.push(a, b, c);
  for (const [i, j] of [[a, b], [b, c], [c, a]]) {
    rows[i].add(j);
    rows[j].add(i);
  }
};
for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
  const a = y * columns + x, b = a + 1, c = a + columns, d = c + 1;
  addFace(a, b, d);
  addFace(a, d, c);
}
const neighbourStart = new Int32Array(10);
const neighbour = [];
for (let i = 0; i < rows.length; i++) {
  neighbour.push(...rows[i]);
  neighbourStart[i + 1] = neighbour.length;
}
const dynamics = createBodyDynamics(
  restPositions, 9, () => 'abdomen', neighbourStart, Int32Array.from(neighbour), faces
);
assert.ok(dynamics.materialLinkCount > 0, 'Production dynamics builds stretch and shear links');
assert.ok(dynamics.materialTriangleCount > 0, 'Production dynamics builds coarse surface-area constraints');
dynamics.impulse({x: 0.12, y: 0.12, z: 0.008}, {x: 0, y: 0, z: 1}, 0.8, 0.2);
assert.equal(dynamics.step(1 / 60), true, 'A local impulse activates the body dynamics');
const offset = [0, 0, 0];
let visibleMotion = 0;
for (let i = 0; i < 9; i++) {
  dynamics.offset(i, offset);
  visibleMotion = Math.max(visibleMotion, Math.hypot(...offset));
}
assert.ok(visibleMotion > 1e-6, 'XPBD-driven particle motion reaches the skin offsets');
assert.ok(Number.isFinite(dynamics.materialStrain), 'The live material strain diagnostic stays finite');
dynamics.reset();

console.log('XPBD Neo-Hookean membrane tests passed.');
