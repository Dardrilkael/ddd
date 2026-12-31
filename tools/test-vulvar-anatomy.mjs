import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createVulvarAnatomy, VULVAR_REFERENCE} from '../src/fabric/vulvar-anatomy.js';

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
const anatomy = createVulvarAnatomy({THREE, bodyGroup, body, material: skinMaterial});
const expected = [
  'Mons pubis', 'Labia majora left', 'Labia majora right',
  'Labia minora left', 'Labia minora right', 'Clitoral hood',
  'Clitoris', 'Urethral meatus', 'Vaginal opening'
];

assert.deepEqual(anatomy.partNames, expected);
assert.equal(anatomy.parts.length, expected.length);
assert.equal(anatomy.group.parent, bodyGroup);
assert.equal(anatomy.reference, VULVAR_REFERENCE);
assert.ok(Number.isFinite(anatomy.forkZ));
assert.ok(anatomy.scale > 0);
assert.equal(anatomy.projection.length, expected.length);

for (const part of anatomy.parts) {
  const position = part.geometry.getAttribute('position');
  const index = part.geometry.index.array;
  assert.ok(position.count > 0);
  assert.ok(index.length > 0);
  assert.ok(part.geometry.boundingBox);
  assert.equal(part.geometry.userData.procedural.generator, 'reference-calibrated-radial-surface-v3');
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
assert.ok(byName['Labia majora left'].geometry.boundingBox.max.x < 0);
assert.ok(byName['Labia majora right'].geometry.boundingBox.min.x > 0);
assert.ok(byName['Labia minora left'].geometry.boundingBox.max.x < 0);
assert.ok(byName['Labia minora right'].geometry.boundingBox.min.x > 0);
assert.ok(byName['Vaginal opening'].geometry.boundingBox.max.z > byName['Vaginal opening'].geometry.boundingBox.min.z);

anatomy.setVisible(false);
assert.equal(anatomy.group.visible, false);
anatomy.setVisible(true);
assert.equal(anatomy.group.visible, true);
anatomy.dispose();
assert.equal(anatomy.group.parent, null);
console.log('Procedural anatomy tests passed: nine closed radial surfaces with finite non-degenerate geometry.');


// Reproduce the topological gap at the central pubic midline: real mesh rays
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
    config: {lowerAbdomenY: 3.0},
    sampleTorso() { return {width: 0.6, front: 0, back: -0.2}; },
    samplePelvis(height, sinAngle, cosAngle, dimensions) {
      const halfDepth = 0.5 * (dimensions.front - dimensions.back);
      const midDepth = 0.5 * (dimensions.front + dimensions.back);
      return new THREE.Vector3(
        dimensions.width * sinAngle,
        height,
        midDepth + halfDepth * Math.max(0, cosAngle)
      );
    }
  }
};
gapGroup.updateMatrixWorld(true);
const gapAnatomy = createVulvarAnatomy({
  THREE, bodyGroup: gapGroup, body: gapBody, material: skinMaterial
});
const monsProjection = gapAnatomy.projection.find(item => item.name === 'Mons pubis');
assert.ok(monsProjection.projected > 0, 'mons still uses actual DDD skin wherever it exists');
assert.ok(monsProjection.parametric > 0, 'mons fills central ray holes from DDD pelvis evaluator');
assert.equal(monsProjection.fallback, 0, 'parametric pelvis samples avoid nearest-neighbour smearing');
gapAnatomy.dispose();
