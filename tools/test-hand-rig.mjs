#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createHandRig} from '../src/fabric/hand-rig.js';
import {createSdfHandGeometry, nails as createSdfNails} from '../src/fabric/upper-body/sdf-hand.js';
import {bindHand as bindSdfHand, HandMotion} from '../src/fabric/upper-body/sdf-hand-rig.js';

const geometry = createUpperBodyGeometry();
const position = geometry.getAttribute('position');
const indexBefore = Array.from(geometry.index.array);
const rest = new Float32Array(position.array);
const handData = geometry.userData.bodySurface.landmarks.hands;
assert.equal(handData.length, 10, 'five digits on each hand');

for (const side of ['right', 'left']) {
  const digits = handData.filter(digit => digit.side === side);
  assert.equal(digits.length, 5);
  for (const digit of digits) {
    assert.ok(digit.rows.length > 4, side + '/' + digit.name + ' has loft rows');
    assert.equal(digit.joints.length, 4);
    assert.ok(digit.rows.every(row => row.vertices.length > 0));
    assert.ok(digit.rows.every((row, i) => i === 0 || row.t > digit.rows[i - 1].t));
  }
}

function ringRadius(row) {
  const points = row.vertices.map(vertex => new THREE.Vector3().fromBufferAttribute(position, vertex));
  const center = points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).multiplyScalar(1 / points.length);
  return points.reduce((sum, point) => sum + point.distanceTo(center), 0) / points.length;
}
function rowNear(digit, t) {
  return digit.rows.reduce((best, row) => Math.abs(row.t - t) < Math.abs(best.t - t) ? row : best);
}
for (const digit of handData) {
  const pip = ringRadius(rowNear(digit, 0.36));
  const pipBefore = ringRadius(rowNear(digit, 0.29));
  const pipAfter = ringRadius(rowNear(digit, 0.43));
  const dip = ringRadius(rowNear(digit, 0.70));
  const dipBefore = ringRadius(rowNear(digit, 0.64));
  const dipAfter = ringRadius(rowNear(digit, 0.76));
  assert.ok(pip > pipBefore * 1.025 && pip > pipAfter * 1.025,
    digit.side + '/' + digit.name + ' has a visible PIP knuckle contour');
  assert.ok(dip > dipBefore * 1.015 && dip > dipAfter * 1.015,
    digit.side + '/' + digit.name + ' has a visible DIP knuckle contour');
}

const rig = createHandRig({THREE, geometry});
const affected = digit => new Set(digit.rows.flatMap(row => row.vertices));
const rightIndex = handData.find(digit => digit.side === 'right' && digit.name === 'index');
const leftIndex = handData.find(digit => digit.side === 'left' && digit.name === 'index');
const rightIndexVertices = affected(rightIndex);
const leftIndexVertices = affected(leftIndex);
const rightMiddle = handData.find(digit => digit.side === 'right' && digit.name === 'middle');
const rightMiddleVertices = affected(rightMiddle);

rig.pose({right: {index: {mcp: 0.82, pip: 0.58, dip: 0.34}}});
assert.ok([...rightIndexVertices].some(vertex => {
  const offset = vertex * 3;
  return Math.hypot(position.array[offset] - rest[offset],
    position.array[offset + 1] - rest[offset + 1],
    position.array[offset + 2] - rest[offset + 2]) > 1e-5;
}), 'posed index finger moves');
for (const vertex of leftIndexVertices) {
  const offset = vertex * 3;
  assert.deepEqual(Array.from(position.array.slice(offset, offset + 3)),
    Array.from(rest.slice(offset, offset + 3)), 'opposite hand remains unchanged');
}
for (const vertex of rightMiddleVertices) {
  const offset = vertex * 3;
  assert.deepEqual(Array.from(position.array.slice(offset, offset + 3)),
    Array.from(rest.slice(offset, offset + 3)), 'neighbouring finger remains unchanged');
}
assert.ok([...position.array].every(Number.isFinite), 'posed positions remain finite');
assert.ok([...geometry.getAttribute('normal').array].every(Number.isFinite), 'posed normals remain finite');
assert.deepEqual(Array.from(geometry.index.array), indexBefore, 'posing never changes topology');

rig.reset();
assert.deepEqual(Array.from(position.array), Array.from(rest), 'reset restores exact rest positions');
assert.deepEqual(Array.from(geometry.index.array), indexBefore, 'reset preserves indices');

for (const digit of handData.filter(item => item.side === 'right')) {
  rig.pose({right: {[digit.name]: [0.7, 0.48, 0.3]}});
  assert.ok([...affected(digit)].some(vertex => {
    const offset = vertex * 3;
    return Math.hypot(position.array[offset] - rest[offset],
      position.array[offset + 1] - rest[offset + 1],
      position.array[offset + 2] - rest[offset + 2]) > 1e-5;
  }), digit.name + ' articulates independently');
  rig.reset();
}

rig.pose({left: {thumb: {mcp: 9, pip: 9, dip: 9}}});
assert.ok([...position.array].every(Number.isFinite), 'clamped extreme pose remains finite');
rig.reset();

console.log('Articulated hand rig tests passed.');


{
  const sdfGeometry = createSdfHandGeometry();
  const sdfPosition = sdfGeometry.getAttribute('position');
  const sdfIndex = sdfGeometry.index.array;
  assert.ok(sdfPosition.count > 5000, 'SDF hand has a dense extracted surface');
  assert.ok(sdfIndex.length > 30000 && sdfIndex.length % 3 === 0, 'SDF hand has indexed triangles');
  assert.ok([...sdfPosition.array].every(Number.isFinite), 'SDF positions are finite');
  assert.ok([...sdfGeometry.getAttribute('normal').array].every(Number.isFinite), 'SDF normals are finite');
  assert.ok(sdfGeometry.boundingBox.max.y <= 0.43, 'SDF wrist is cropped at the forearm overlap');
  assert.ok(sdfGeometry.boundingBox.min.y < -5.0, 'SDF surface includes fingertips');

  const plateGroup = new THREE.Group();
  const plateMaterial = new THREE.MeshBasicMaterial();
  const plates = createSdfNails(plateGroup, plateMaterial);
  assert.equal(plates.length, 5, 'one nail plate per digit');
  const sdfRig = bindSdfHand(sdfGeometry, plates);
  const sdfRest = new Float32Array(sdfPosition.array);
  const curl = new Float64Array(7);
  curl[1] = 1.1;
  sdfRig.pose(curl);
  assert.ok([...sdfPosition.array].some((value, index) => Math.abs(value - sdfRest[index]) > 1e-5),
    'reference SDF finger deforms');
  assert.ok([...sdfPosition.array].every(Number.isFinite), 'posed SDF hand remains finite');
  assert.ok([...sdfGeometry.getAttribute('normal').array].every(Number.isFinite), 'posed SDF normals remain finite');
  assert.ok(Math.abs(plates[1].matrix.determinant() - 1) < 1e-6, 'posed nail transform remains rigid');
  sdfRig.pose(new Float64Array(7));
  assert.deepEqual(Array.from(sdfPosition.array), Array.from(sdfRest), 'SDF hand resets exactly');

  const motion = new HandMotion();
  motion.snap(-0.8);
  assert.ok(motion.step(1 / 60, null), 'motion impulse advances the hand');
  for (let i = 0; i < 90; i++) motion.step(1 / 60, null);
  assert.ok(motion.values.every(value => value === 0), 'motion impulse returns to rest');

  plates.forEach(plate => plate.geometry.dispose());
  sdfGeometry.dispose();
  plateMaterial.dispose();
}
