#!/usr/bin/env node
// Runs on the real upper body and stand-in leg tubes, so needs no body data.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createJoints, MOTIONS} from '../src/fabric/joints.js';

const bodyGroup = new THREE.Group();
const leg = side => new THREE.CylinderGeometry(0.3, 0.15, 2.4, 40, 80, true)
  .rotateX(Math.PI / 2).translate(side * 0.42, 0.02, -2);
const meshes = [createUpperBodyGeometry({THREE}), leg(-1), leg(1)].map(g => new THREE.Mesh(g));
bodyGroup.add(...meshes);
const before = meshes.map(m => m.geometry.getAttribute('position').array.slice());
const joints = createJoints({THREE, bodyGroup, meshes});

let time = 0;
const run = pose => { joints.setPose(pose); for (let i = 0; i < 6; i++) joints.update(time += 1 / 60); };
const bounds = i => new THREE.Box3().setFromBufferAttribute(joints.meshes[i].geometry.getAttribute('position'));

run({rightKnee: 90});
assert.ok(bounds(2).min.y < -0.6, 'knee bends backwards');
assert.ok(bounds(1).min.y > -0.4, 'other leg stays put');
for (let t = 0; t < 2; t += 0.1) { run(MOTIONS.walk(t)); run(MOTIONS.wave(t)); }
for (const m of joints.meshes) assert.ok(m.geometry.getAttribute('position').array.every(Number.isFinite));
joints.setPose();
for (let i = 0; i < 300; i++) joints.update(time += 1 / 60);
assert.equal(joints.active, false, 'settles back');
meshes.forEach((m, i) => {
  assert.ok(m.visible);
  assert.deepEqual(m.geometry.getAttribute('position').array, before[i], 'sources untouched');
});
console.log('joints: ok');
