import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createAnteriorSurfaceDetails, ANTERIOR_SURFACE_REFERENCE} from '../src/fabric/anterior-surface-details.js';

const bodyGroup = new THREE.Group();
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.Float32BufferAttribute([
  -0.6, 0, -1.8, 0.6, 0, -1.8, 0.6, 0, 1.0, -0.6, 0, 1.0
], 3));
geometry.setIndex([0, 2, 1, 0, 3, 2]);
geometry.computeVertexNormals();
geometry.computeBoundingBox();
const skinMaterial = new THREE.MeshPhysicalMaterial({color: 0xc99f8d, side: THREE.DoubleSide});
const skin = new THREE.Mesh(geometry, skinMaterial);
bodyGroup.add(skin);
bodyGroup.updateMatrixWorld(true);
const body = {meshes: [skin], bridgeMesh: skin};
const anatomy = createAnteriorSurfaceDetails({THREE, bodyGroup, body, material: skinMaterial});
const expected = [
  'Central frontal pad', 'Outer medial fold left', 'Outer medial fold right',
  'Inner medial fold left', 'Inner medial fold right', 'Upper medial cap',
  'Central detail', 'Lower central marker', 'Lower central recess'
];

assert.deepEqual(anatomy.partNames, expected);
assert.equal(anatomy.parts.length, expected.length);
assert.equal(anatomy.group.parent, bodyGroup);
assert.equal(anatomy.reference, ANTERIOR_SURFACE_REFERENCE);
assert.ok(Number.isFinite(anatomy.forkZ));
assert.ok(anatomy.scale > 0);
assert.equal(anatomy.projection.length, expected.length);

for (const part of anatomy.parts) {
  const position = part.geometry.getAttribute('position');
  const index = part.geometry.index.array;
  assert.ok(position.count > 0);
  assert.ok(index.length > 0);
  assert.ok(part.geometry.boundingBox);
  assert.equal(part.geometry.userData.procedural.generator, 'reference-calibrated-radial-surface-v5');
  assert.equal(part.geometry.userData.procedural.independentSurface, true);
  assert.ok(part.userData.procedural.projectedSamples + part.userData.procedural.parametricSamples > part.userData.procedural.fallbackSamples);
  assert.ok(part.userData.procedural.fallbackSamples < position.count / 4);
  for (let i = 0; i < position.count; i++) {
    assert.ok(Number.isFinite(position.getX(i)));
    assert.ok(Number.isFinite(position.getY(i)));
    assert.ok(Number.isFinite(position.getZ(i)));
  }
  const point = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    const a = point.fromBufferAttribute(position, index[i]);
    const b = new THREE.Vector3().fromBufferAttribute(position, index[i + 1]);
    const c = new THREE.Vector3().fromBufferAttribute(position, index[i + 2]);
    assert.ok(b.sub(a).cross(c.sub(a)).lengthSq() > 1e-16,
      part.name + ' contains a degenerate triangle at ' + (i / 3));
  }
}

const byName = Object.fromEntries(anatomy.parts.map(part => [part.name, part]));
assert.ok(byName['Outer medial fold left'].geometry.boundingBox.max.x < 0);
assert.ok(byName['Outer medial fold right'].geometry.boundingBox.min.x > 0);
assert.ok(byName['Inner medial fold left'].geometry.boundingBox.max.x < 0);
assert.ok(byName['Inner medial fold right'].geometry.boundingBox.min.x > 0);
assert.ok(byName['Lower central recess'].geometry.boundingBox.max.z > byName['Lower central recess'].geometry.boundingBox.min.z);

anatomy.setVisible(false);
assert.equal(anatomy.group.visible, false);
anatomy.setVisible(true);
assert.equal(anatomy.group.visible, true);
anatomy.dispose();
assert.equal(anatomy.group.parent, null);
console.log('Procedural anatomy tests passed: nine closed radial surfaces with finite non-degenerate geometry.');


// Reproduce the topological gap at the central anterior centerline: real mesh rays
// hit the left/right halves, while the exact waist evaluator must fill only
// the missing center samples without pulling a remote vertex across the hole.
function makePlanePatch(minX, maxX) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    minX, 0, -1, maxX, 0, -1, maxX, 0, 0.5, minX, 0, 0.5
  ], 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  g.computeVertexNormals();
  g.computeBoundingBox();
  return g;
}
const gapGroup = new THREE.Group();
const leftHalf = new THREE.Mesh(makePlanePatch(-0.7, -0.04), skinMaterial);
const rightHalf = new THREE.Mesh(makePlanePatch(0.04, 0.7), skinMaterial);
gapGroup.add(leftHalf, rightHalf);
const forkGeometry = new THREE.BufferGeometry();
forkGeometry.setAttribute('position', new THREE.Float32BufferAttribute([
  -0.1, 0, -0.6, 0.1, 0, -0.6, 0.1, 0, -0.5, -0.1, 0, -0.5
], 3));
forkGeometry.computeBoundingBox();
const gapBody = {
  meshes: [leftHalf, rightHalf],
  bridgeMesh: new THREE.Mesh(forkGeometry, skinMaterial),
  bodyParameters: {pelvisWidth: 1, pelvisDepth: 1},
  evaluator: {
    surface(u, v, side) {
      const medialU = 0.5 - side / 8;
      const lateral = 0.08 + side * (u - medialU) * 2.56;
      const height = v * 3.92;
      const depth = 0.12 + 0.025 * Math.cos((u - 0.5) * Math.PI * 2);
      return new THREE.Vector3(side * lateral, height, depth);
    }
  }
};
gapGroup.updateMatrixWorld(true);
const gapAnatomy = createAnteriorSurfaceDetails({
  THREE, bodyGroup: gapGroup, body: gapBody, material: skinMaterial
});
const central frontal padProjection = gapAnatomy.projection.find(item => item.name === 'Central frontal pad');
assert.equal(central frontal padProjection.projected, 0, 'central frontal pad uses one consistent parametric source when the evaluator is available');
assert.ok(central frontal padProjection.parametric > 0, 'central frontal pad is generated from DDD anterior surface evaluator');
assert.equal(central frontal padProjection.fallback, 0, 'parametric samples avoid nearest-neighbour smearing');
gapAnatomy.dispose();
