import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as THREE from 'three';
import {decodeMesh} from '../src/core/mesh-format.js';
import {createSdfHandGeometry} from '../src/fabric/upper-body/sdf-hand.js';
import {bakeHand, HAND_FILE} from './bake-meshes.mjs';

const load = bytes => decodeMesh(THREE, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
const saved = load(readFileSync(HAND_FILE)), fresh = load(bakeHand());
assert.equal(saved.header.source, fresh.header.source,
  'the hand generator changed: run npm run bake and commit assets/');

const made = createSdfHandGeometry(), {geometry} = fresh;
for (const name of ['position', 'normal']) {
  assert.deepEqual(geometry.getAttribute(name).array, made.getAttribute(name).array, name + ' survives the file');
}
assert.deepEqual([...geometry.index.array], [...made.index.array], 'triangles survive the file');
assert.deepEqual(geometry.userData, made.userData);
assert.equal(saved.geometry.getAttribute('position').count, made.getAttribute('position').count);
console.log('Mesh format tests passed.');
