import assert from 'node:assert/strict';
import * as THREE from 'three';
import {findNippleCenters, readSkinSettings, SKIN_DEFAULTS} from '../src/fabric/skin-texture.js';

assert.equal(SKIN_DEFAULTS.nipples, 1, 'nipple-region detail has a natural default');
assert.equal(readSkinSettings({nipples: 9}).nipples, 2, 'detail is clamped at its upper bound');
assert.equal(readSkinSettings({nipples: -1}).nipples, 0, 'detail can be disabled');
assert.equal(readSkinSettings({nipples: 0.65}).nipples, 0.65, 'saved detail values are retained');
assert.equal(readSkinSettings({nipples: Number.NaN}).nipples, 1, 'invalid values retain the default');

const material = {};
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.Float32BufferAttribute([
  -0.31, 0.52, 0.80,
  -0.32, 0.78, 0.82,
   0.31, 0.49, 0.81,
   0.33, 0.75, 0.83,
   0.05, 1.20, 0.85,
   0.40, 1.10, 1.70,
   0.90, 1.30, 0.80,
  -0.40, 1.30, 0.10
], 3));
const root = new THREE.Group();
root.add(new THREE.Mesh(geometry, material));
root.updateMatrixWorld(true);
const centers = findNippleCenters(THREE, root, material, new THREE.Matrix4());

assert.ok(Math.abs(centers[0].x - -0.32) < 1e-6);
assert.ok(Math.abs(centers[0].y - 0.78) < 1e-6);
assert.ok(Math.abs(centers[0].z - 0.82) < 1e-6);
assert.ok(Math.abs(centers[1].x - 0.33) < 1e-6);
assert.ok(Math.abs(centers[1].y - 0.75) < 1e-6);
assert.ok(Math.abs(centers[1].z - 0.83) < 1e-6);

const emptyCenters = findNippleCenters(THREE, new THREE.Group(), material, new THREE.Matrix4());
assert.equal(emptyCenters[0].y, -1e3);
assert.equal(emptyCenters[1].y, -1e3);

console.log('Skin texture tests passed: chest landmarks and nipple detail settings.');
