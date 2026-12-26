import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSkirtSurface, createLegSurface} from '../src/fabric/geometry.js';
import {createDrape} from '../src/fabric/drape.js';
import {createProceduralLowerBody, lowerBodyDistance} from '../src/fabric/body.js';

const surface = createSkirtSurface();
const skirtMesh = new THREE.Mesh(surface.geometry, new THREE.MeshBasicMaterial({side: THREE.DoubleSide}));
assert.equal(surface.geometry.attributes.position.count, (576 + 1) * (36 + 1));
assert.equal(surface.geometry.attributes.uv.count, surface.geometry.attributes.position.count);
assert.ok(surface.geometry.index.count > 576 * 36 * 5);

const foldProfileAnchors = [0, 0.065, 0.14, 0.24, 0.3, 0.4, 0.5, 0.67, 0.86];
const sampledFoldCoordinates = [];
const drape = createDrape({
  THREE,
  mesh: skirtMesh,
  sampleSurface: (u, v, target) => {
    if (v === 0) sampledFoldCoordinates.push(u);
    return surface.sample(u, v, target);
  },
  bodyRadiusAt: surface.bodyRadiusAt,
  material: {m: 1.18, restore: 1.48, wind: 0.73, bend: 1},
  profileAnchors: foldProfileAnchors,
  profileSubdivisions: 18
});
assert.equal(drape.segments, 162);
assert.equal(drape.rows, 18);
assert.equal(drape.particleCount, 162 * 19);
assert.equal(drape.constraintCount, 20736);
assert.deepEqual(sampledFoldCoordinates.slice(0, 9), foldProfileAnchors.map(value => value / 18));
assert.equal(sampledFoldCoordinates[9], 1 / 18, 'The next coarse interval starts at the next fold subdivision.');

const grabbed = drape.begin(new THREE.Vector3(0.84, 0.02, -0.40));
assert.equal(grabbed, true, 'A point near the front hem should find a drape pin');
drape.move(new THREE.Vector3(0.98, 0.12, -0.55));
for (let i = 0; i < 18; i++) drape.step(1 / 60, 0.8);
drape.release();
drape.step(1 / 60, 0.4);

const positions = skirtMesh.geometry.attributes.position.array;
assert.ok([...positions].every(Number.isFinite), 'Drape output must stay finite');
assert.ok(drape.active === false || drape.active === true);
drape.reset();
assert.ok([...skirtMesh.geometry.attributes.position.array].every(Number.isFinite));
drape.dispose();

const bodyGroup = new THREE.Group();
const legRigs = [];
for (const side of [-1, 1]) {
  const hip = new THREE.Group();
  hip.position.set(side * 0.76, 0, -0.4);
  bodyGroup.add(hip);
  const knee = new THREE.Group();
  knee.position.set(side * 0.055, 0, -1.55);
  hip.add(knee);
  const ankle = new THREE.Group();
  ankle.position.set(0, 0, -1.58);
  knee.add(ankle);
  legRigs.push({side, hip, knee, ankle});
}
bodyGroup.updateMatrixWorld(true);

for (const legRig of legRigs) {
  const leg = createLegSurface({bodyGroup, ...legRig});
  assert.equal(leg.geometry.attributes.position.count, 129 * 185);
  assert.equal(leg.geometry.attributes.uv.count, 129 * 185);
  const points = leg.geometry.attributes.position.array;
  assert.ok([...points].every(Number.isFinite), 'Hosiery rest geometry must be finite');
  const weights = leg.geometry.attributes.fabricWeights.array;
  for (let i = 0; i < weights.length; i += 3) {
    const sum = weights[i] + weights[i + 1] + weights[i + 2];
    assert.ok(Math.abs(sum - 1) < 1e-5, 'Each hosiery vertex must have normalized hip/knee/ankle weights');
  }
}

console.log('Fabric Lab geometry and fixed-step drape tests passed.');
console.log('Skirt render vertices: ' + surface.geometry.attributes.position.count);
console.log('Skirt drape particles: ' + drape.particleCount);
console.log('Hosiery vertices per leg: ' + legRigs.length * 129 * 185 / legRigs.length);


// The Fabric Lab body is generated at runtime as one continuous implicit
// surface. Its attachment rig consists only of transform groups.
const proceduralBodyGroup = new THREE.Group();
const proceduralSkin = new THREE.MeshPhysicalMaterial({color: 0x98a3aa, roughness: 0.56});
const proceduralBody = createProceduralLowerBody({
  THREE,
  bodyGroup: proceduralBodyGroup,
  material: proceduralSkin,
  voxelStep: 0.095
});
const bodyGeometry = proceduralBody.bodyMesh.geometry;
assert.equal(proceduralBody.bodyMesh.userData.procedural.generatedAtRuntime, true);
assert.equal(bodyGeometry.userData.surfaceGenerator, 'signed-distance field + marching tetrahedra');
assert.ok(bodyGeometry.getAttribute('position').count > 1000);
assert.ok(bodyGeometry.index.count > 3000);
assert.ok([...bodyGeometry.getAttribute('position').array].every(Number.isFinite));
assert.ok([...bodyGeometry.getAttribute('normal').array].every(Number.isFinite));
assert.ok(bodyGeometry.boundingBox.min.z < -3.5, 'Generated body includes the feet');
assert.ok(bodyGeometry.boundingBox.max.z > 3.4, 'The torso loft extends beyond the visible waist crop');
assert.ok(lowerBodyDistance(0, 0, 1.9) < 0, 'The waist/torso loft stays continuous above the old flat cut');
let visibleBodyMeshes = 0;
proceduralBodyGroup.traverse(object => {
  if (object.isMesh && object.visible) visibleBodyMeshes++;
});
assert.equal(visibleBodyMeshes, 1, 'The visible skin is one continuous generated mesh');
for (const name of ['Left hip', 'Left knee', 'Left ankle', 'Right hip', 'Right knee', 'Right ankle']) {
  assert.ok(proceduralBody.jointRegistry.get(name), 'Missing garment attachment anchor: ' + name);
}
assert.ok(Math.abs(proceduralBody.jointRegistry.get('Left hip').pivot.position.x + 0.52) < 1e-6);
proceduralBody.dispose();
proceduralSkin.dispose();

console.log('Runtime implicit lower-body generation tests passed.');
