import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSoftSkin} from '../src/fabric/soft-skin.js';

const STEP = 1 / 60;

/** A belly-like sheet in the XZ plane facing +y, with the volume layer on. */
function makeSkin() {
  const geometry = new THREE.PlaneGeometry(1, 1, 40, 40);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.name = 'Belly sheet';
  const skin = createSoftSkin({meshes: [mesh], regionOf: () => 'abdomen'});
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

console.log('Tissue coupling checks passed.');
