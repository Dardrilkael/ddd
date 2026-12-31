import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createVulvarAnatomy, VULVAR_REFERENCE} from '../src/fabric/vulvar-anatomy.js';

const bodyGroup = new THREE.Group();
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.Float32BufferAttribute([
  -0.5, 0, -1.5, 0.5, 0, -1.5, 0.5, 0, 1.0, -0.5, 0, 1.0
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
for (const part of anatomy.parts) {
  const position = part.geometry.getAttribute('position');
  assert.ok(position.count > 0);
  assert.ok(part.geometry.index.count > 0);
  assert.ok(part.geometry.boundingBox);
  assert.equal(part.geometry.userData.procedural.generator, 'reference-calibrated-anatomical-patch-v1');
  assert.match(part.geometry.userData.procedural.source, /no source mesh vertices imported/);
  for (let i = 0; i < position.count; i++) {
    assert.ok(Number.isFinite(position.getX(i)));
    assert.ok(Number.isFinite(position.getY(i)));
    assert.ok(Number.isFinite(position.getZ(i)));
  }
}
const byName = Object.fromEntries(anatomy.parts.map(part => [part.name, part]));
assert.ok(byName['Labia majora left'].geometry.boundingBox.max.x <= 0.001);
assert.ok(byName['Labia majora right'].geometry.boundingBox.min.x >= -0.001);
assert.ok(byName['Vaginal opening'].geometry.boundingBox.max.z > byName['Vaginal opening'].geometry.boundingBox.min.z);
anatomy.setVisible(false);
assert.equal(anatomy.group.visible, false);
anatomy.setVisible(true);
assert.equal(anatomy.group.visible, true);
anatomy.dispose();
assert.equal(anatomy.group.parent, null);
console.log('Procedural anatomy tests passed: ' + expected.length + ' independent surface-projected parts.');
