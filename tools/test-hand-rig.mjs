#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createHandRig} from '../src/fabric/hand-rig.js';
import {createSdfHandGeometry, nails as createSdfNails} from '../src/fabric/upper-body/sdf-hand.js';

const bodyGeometry = createUpperBodyGeometry();
const bodyPosition = bodyGeometry.getAttribute('position');
const bodyRest = new Float32Array(bodyPosition.array);
const bodyIndex = Array.from(bodyGeometry.index.array);
const landmarks = bodyGeometry.userData.bodySurface.landmarks;

assert.equal(landmarks.handGeometry, 'separate-sdf');
assert.equal(landmarks.armTermination, 'capped-at-wrist');
assert.equal(landmarks.hands, undefined, 'legacy rendered hand metadata is removed');
assert.equal(landmarks.digits.length, 5, 'five registration landmark sets remain');
assert.ok(landmarks.digits.every(digit => digit.joints.length === 4));

const template = createSdfHandGeometry();
const nailMaterial = new THREE.MeshBasicMaterial();
const hands = [];
for (const side of ['right', 'left']) {
  const geometry = template.clone();
  const plateGroup = new THREE.Group();
  const plates = createSdfNails(plateGroup, nailMaterial);
  hands.push({side, geometry, plates, plateGroup});
}
template.dispose();

const rig = createHandRig({THREE, geometry: bodyGeometry, hands});
assert.equal(rig.digits.length, 10);
const right = hands.find(hand => hand.side === 'right');
const left = hands.find(hand => hand.side === 'left');
const rightRest = new Float32Array(right.geometry.getAttribute('position').array);
const leftRest = new Float32Array(left.geometry.getAttribute('position').array);
const neutralJoints = rig.jointPositions();
assert.deepEqual(Object.keys(neutralJoints), ['right', 'left']);
assert.deepEqual(Object.keys(neutralJoints.right), ['index', 'middle', 'ring', 'little', 'thumb']);
assert.ok(neutralJoints.right.index.mcp.distanceTo(neutralJoints.right.index.pip) > 0.01,
  'MCP and PIP landmarks form a real proximal phalanx');
assert.ok(neutralJoints.right.index.pip.distanceTo(neutralJoints.right.index.dip) > 0.01,
  'PIP and DIP landmarks form a real middle phalanx');

rig.pose({right: {index: {mcp: 0.82, pip: 0, dip: 0}}});
const mcpPose = rig.jointPositions();
assert.ok(mcpPose.right.index.pip.distanceTo(neutralJoints.right.index.pip) > 0.04,
  'PIP marker follows the proximal phalanx when MCP flexes');
assert.ok(mcpPose.right.index.mcp.distanceTo(neutralJoints.right.index.mcp) < 1e-8,
  'MCP marker remains at its own hinge');
rig.pose({right: {index: {mcp: 0, pip: 0.58, dip: 0}}});
const pipPose = rig.jointPositions();
assert.ok(pipPose.right.index.dip.distanceTo(neutralJoints.right.index.dip) > 0.04,
  'DIP marker follows the middle phalanx when PIP flexes');
assert.ok(pipPose.right.index.pip.distanceTo(neutralJoints.right.index.pip) < 1e-8,
  'PIP marker remains at its own hinge');
assert.ok(pipPose.right.middle.pip.distanceTo(neutralJoints.right.middle.pip) < 1e-8,
  'unposed finger landmarks stay independent');
const rightPosition = right.geometry.getAttribute('position').array;
const leftPosition = left.geometry.getAttribute('position').array;
assert.ok(rightPosition.some((value, index) => Math.abs(value - rightRest[index]) > 1e-5),
  'right index finger moves');
assert.deepEqual(Array.from(leftPosition), Array.from(leftRest), 'opposite hand remains unchanged');
assert.deepEqual(Array.from(bodyPosition.array), Array.from(bodyRest),
  'parametric forearms/body are not deformed by hand poses');
assert.deepEqual(Array.from(bodyGeometry.index.array), bodyIndex, 'body topology stays unchanged');

rig.reset();
assert.deepEqual(Array.from(right.geometry.getAttribute('position').array), Array.from(rightRest),
  'right SDF hand resets exactly');
assert.deepEqual(Array.from(left.geometry.getAttribute('position').array), Array.from(leftRest),
  'left SDF hand resets exactly');
assert.deepEqual(Array.from(bodyPosition.array), Array.from(bodyRest), 'body stays unchanged on reset');

for (const digit of ['index', 'middle', 'ring', 'little', 'thumb']) {
  rig.pose({right: {[digit]: [0.7, 0.48, 0.3]}});
  assert.ok(right.geometry.getAttribute('position').array.some((value, index) =>
    Math.abs(value - rightRest[index]) > 1e-5), digit + ' articulates independently');
  rig.reset();
}
rig.pose({left: {thumb: {mcp: 9, pip: 9, dip: 9}}});
assert.ok([...left.geometry.getAttribute('position').array].every(Number.isFinite),
  'clamped extreme pose remains finite');
rig.reset();

for (const hand of hands) {
  hand.geometry.dispose();
  hand.plates.forEach(plate => plate.geometry.dispose());
}
nailMaterial.dispose();
bodyGeometry.dispose();
console.log('SDF-only hand rig tests passed.');
