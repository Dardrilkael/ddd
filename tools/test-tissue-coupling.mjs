import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSoftSkin} from '../src/fabric/soft-skin.js';
import {createTetTissue} from '../src/fabric/tet-tissue.js';

const STEP = 1 / 60;

/** A belly-like sheet in the XZ plane facing +y, with the volume layer on. */
function makeSkin() {
  const geometry = new THREE.PlaneGeometry(1, 1, 40, 40);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.name = 'Belly sheet';
  const skin = createSoftSkin({THREE, meshes: [mesh], regionOf: () => 'abdomen'});
  assert.equal(skin.setVolumetric(true, 'abdomen'), true);
  return {skin, position: geometry.getAttribute('position'), rest: geometry.getAttribute('position').array.slice()};
}

const farthest = ({position, rest}) =>
  position.array.reduce((most, value, i) => Math.max(most, Math.abs(value - rest[i])), 0);
const pressCentre = skin => skin.beginPress(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));

// The volume runs on the fixed clock, so the frame rate cannot change the result.
const fast = makeSkin(), slow = makeSkin();
for (const body of [fast, slow]) { pressCentre(body.skin); body.skin.bounce(); }
for (let i = 0; i < 60; i++) fast.skin.step(STEP);
for (let i = 0; i < 30; i++) slow.skin.step(2 * STEP);
for (let i = 0; i < fast.rest.length; i++) {
  assert.ok(Math.abs(fast.position.array[i] - slow.position.array[i]) < 1e-6, 'frame rate changes the surface');
}

// A held press plus a bounce stays bounded, then everything comes to rest together.
const body = makeSkin();
const id = pressCentre(body.skin);
body.skin.bounce();
let most = 0;
for (let i = 0; i < 180; i++) {
  body.skin.step(STEP);
  most = Math.max(most, farthest(body));
}
assert.ok(Number.isFinite(most) && most > 0.01 && most < 0.3, 'unbounded or missing motion: ' + most);
body.skin.endPress(id);
for (let i = 0; i < 600; i++) body.skin.step(STEP);
assert.ok(farthest(body) < 2e-3, 'the surface did not settle: ' + farthest(body));
assert.equal(body.skin.metrics.awakeVertexCount, 0, 'vertices stayed awake');

// An outside impulse reaches the free tetrahedral nodes and then dies out.
const rest = new Float32Array(121 * 3), indices = [];
for (let j = 0; j <= 10; j++) for (let i = 0; i <= 10; i++) {
  rest.set([i / 10 - 0.5, 0, j / 10 - 0.5], (j * 11 + i) * 3);
  indices.push(j * 11 + i);
}
const tet = createTetTissue(rest, indices, {front: 1, nu: 4, nv: 4, nw: 2, depth: 0.2, mu: 1500, drag: 7});
tet.push(60, 0, 1, 0);
tet.commit();
assert.ok(tet.velocityAt(60, [0, 0, 0])[1] > 0, 'the push did not reach the volume');
tet.step(STEP);
assert.ok(tet.offset(60, [0, 0, 0])[1] > 0, 'the volume did not move');
for (let i = 0; i < 600; i++) tet.step(STEP);
assert.ok(Math.abs(tet.offset(60, [0, 0, 0])[1]) < 1e-4, 'the volume did not return');

console.log('Tissue coupling checks passed.');
