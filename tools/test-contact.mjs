#!/usr/bin/env node
// Floor and body contact on synthetic shapes and on the real upper body with
// stand-in leg tubes, so needs no body data.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createContact} from '../src/fabric/contact.js';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createJoints} from '../src/fabric/joints.js';

/** Welded points, neighbours and outward normals of one or more spheres. */
function spheres(centres) {
  const points = [], normals = [], adjacency = [], segment = [];
  centres.forEach((centre, s) => {
    const geometry = new THREE.IcosahedronGeometry(0.4, 12), p = geometry.getAttribute('position');
    const ids = new Map(), corners = [];
    for (let i = 0; i < p.count; i++) {
      const n = new THREE.Vector3().fromBufferAttribute(p, i).normalize();
      const key = n.toArray().map(v => Math.round(v * 1000)).join();
      if (!ids.has(key)) {
        ids.set(key, segment.length); segment.push(s); adjacency.push(new Set());
        normals.push(...n.toArray()); points.push(...n.multiplyScalar(0.4).add(centre).toArray());
      }
      corners.push(ids.get(key));
    }
    for (let i = 0; i < corners.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const a = corners[i + k], b = corners[i + (k + 1) % 3];
        adjacency[a].add(b); adjacency[b].add(a);
      }
    }+  });
  return {points: Float32Array.from(points), normals: Float32Array.from(normals),
    adjacency: adjacency.map(set => [...set]), segment: Int8Array.from(segment)};
}

// Floor: nothing stays below it, and the squashed ball gets wider.
{
  const ball = spheres([new THREE.Vector3(0, 0, 0.3)]);
  const contact = createContact({rest: ball.points.slice(), adjacency: ball.adjacency, segment: ball.segment});
  const before = ball.points.slice();
  contact.apply(ball.points, ball.normals, 0);
  assert.ok(ball.segment.keys().every(i => ball.points[i * 3 + 2] >= 0), 'nothing below the floor');
  const widened = Math.max(...ball.segment.keys().map(i =>
    Math.hypot(ball.points[i * 3], ball.points[i * 3 + 1]) - Math.hypot(before[i * 3], before[i * 3 + 1])));
  assert.ok(widened > 0.005, 'flesh moves out sideways: ' + widened);
}

// Two limbs: at rest apart, then pushed into each other.
{
  const pair = spheres([new THREE.Vector3(-0.8, 0, 2), new THREE.Vector3(0.8, 0, 2)]);
  const contact = createContact({rest: pair.points.slice(), adjacency: pair.adjacency, segment: pair.segment});
  const apart = pair.points.slice();
  contact.apply(pair.points, pair.normals, 0);
  assert.deepEqual(pair.points, apart, 'separate limbs are left alone');
  for (const i of pair.segment.keys()) pair.points[i * 3] += pair.segment[i] ? -0.5 : 0.5;
  const overlap = () => {
    let left = -Infinity, right = Infinity;
    for (const i of pair.segment.keys()) {
      const [x, y, z] = pair.points.subarray(i * 3, i * 3 + 3);
      if (Math.hypot(y, z - 2) > 0.1) continue;
      if (pair.segment[i] === 0 && x > -0.3) left = Math.max(left, x);
      if (pair.segment[i] === 1 && x < 0.3) right = Math.min(right, x);
    }
    return left - right;
  };
  const before = overlap();
  contact.apply(pair.points, pair.normals, 0);
  assert.ok(before > 0.15 && overlap() < 0.02, `overlap ${before} -> ${overlap()}`);
  const mean = pair.segment.keys().reduce((sum, i) => sum + pair.points[i * 3], 0);
  assert.ok(Math.abs(mean / pair.segment.length) < 1e-3, 'both sides give equally');
}

// On the posed body.
const bodyGroup = new THREE.Group();
const leg = side => new THREE.CylinderGeometry(0.3, 0.15, 2.4, 40, 80, true)
  .rotateX(Math.PI / 2).translate(side * 0.42, 0.02, -2);
const meshes = [createUpperBodyGeometry({THREE}), leg(-1), leg(1)].map(g => new THREE.Mesh(g));
bodyGroup.add(...meshes);
const joints = createJoints({THREE, bodyGroup, meshes});
joints.softness = () => 0.8;
let time = 0;
const run = pose => { joints.setPose(pose); for (let i = 0; i < 3; i++) joints.update(time += 1 / 60); };
const lowest = () => Math.min(...joints.meshes.map(mesh => {
  const p = mesh.geometry.getAttribute('position');
  let low = Infinity;
  for (let i = 0; i < p.count; i++) low = Math.min(low, p.getZ(i));
  return low;
}));
const floor = meshes[0].geometry.userData.bodySurface.floorZ;
for (const recline of [90, -90]) {
  joints.contact = false; run({recline});
  joints.contact = true; run({recline});
  assert.ok(lowest() >= floor - 1e-4, `lying ${recline}: ${lowest()} is below the floor`);
  assert.ok(lowest() < floor + 1e-3, `lying ${recline}: the body touches the floor`);
}
run({lean: 90, spine: 60, leftElbow: 130, rightElbow: 130, leftKnee: 120, rightKnee: 120, leftHip: 80, rightHip: 80});
for (const mesh of joints.meshes) {
  assert.ok(mesh.geometry.getAttribute('position').array.every(Number.isFinite), 'finite positions');
  assert.ok(mesh.geometry.getAttribute('normal').array.every(Number.isFinite), 'finite normals');
}
console.log('Contact tests passed.');
