#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createShoulderGirdle, shoulderGirdleAngles} from '../src/fabric/upper-body/shoulder-girdle.js';

const H = 7.68, floorZ = -4.54;
const landmarks = {
  shoulderOrigin: [0.0973 * H, 0.01302 * H, floorZ + 0.79237 * H]
};
const rig = createShoulderGirdle({THREE, stature: H, floorZ, landmarks});
const parts = ['Sternoclavicular', 'ClavicleMid', 'Acromioclavicular',
  'Acromion', 'Shoulder', 'Coracoid', 'ScapularSpine', 'MedialBorder', 'InferiorAngle'];

const zero = shoulderGirdleAngles(0);
for (const key of ['scapularUpwardRotation', 'scapularPosteriorTilt',
  'scapularExternalRotation', 'clavicleElevation', 'clavicleRetraction',
  'humeralInternalRotation', 'scapularAnteriorTiltFromInternalRotation']) {
  assert.equal(zero[key], 0, key + ' rests at zero');
}
const mid = shoulderGirdleAngles(45), high = shoulderGirdleAngles(90);
for (const key of ['scapularUpwardRotation', 'scapularPosteriorTilt',
  'scapularExternalRotation', 'clavicleElevation', 'clavicleRetraction']) {
  assert.ok(mid[key] > zero[key] && high[key] > mid[key], key + ' increases smoothly with elevation');
  assert.ok(Number.isFinite(high[key]), key + ' remains finite');
}
assert.deepEqual(shoulderGirdleAngles(120), shoulderGirdleAngles(90), 'input clamps at the existing 90 degree shoulder limit');
assert.deepEqual(shoulderGirdleAngles(-20), zero, 'negative elevation clamps to rest');
const highInternal = shoulderGirdleAngles(90, 70);
const lowElevationInternal = shoulderGirdleAngles(0, 70);
assert.equal(highInternal.humeralInternalRotation, 70);
assert.ok(highInternal.scapularAnteriorTiltFromInternalRotation > 6,
  'high internal rotation adds a modest anterior-tilt response at elevated arm positions');
assert.equal(lowElevationInternal.scapularAnteriorTiltFromInternalRotation, 0,
  'the internal-rotation scapular coupling is gated when the arm is by the side');
assert.ok(highInternal.scapularPosteriorTilt < high.scapularPosteriorTilt,
  'internal rotation reduces posterior tilt (anterior tilt bias)');

const leftRest = Object.fromEntries(rig.landmarks('left').map(marker => [marker.name.slice(4), marker.position]));
const rightRest = Object.fromEntries(rig.landmarks('right').map(marker => [marker.name.slice(5), marker.position]));
for (const name of parts) {
  assert.ok(leftRest[name] && rightRest[name], 'both sides define ' + name);
  assert.ok(Math.abs(leftRest[name].x + rightRest[name].x) < 1e-10, name + ' mirrors across the midline');
  assert.ok(Math.abs(leftRest[name].y - rightRest[name].y) < 1e-10, name + ' preserves depth symmetry');
  assert.ok(Math.abs(leftRest[name].z - rightRest[name].z) < 1e-10, name + ' preserves height symmetry');
}
for (const side of ['left', 'right']) {
  const rest = rig.pose(side, 0), raised = rig.pose(side, 90);
  const internallyRotated = rig.pose(side, 90, 70);
  assert.ok(internallyRotated.InferiorAngle.distanceTo(raised.InferiorAngle) > 0.01,
    side + ' elevated internal rotation changes scapular orientation');
  for (const [name, point] of Object.entries(raised)) {
    assert.ok(point.toArray().every(Number.isFinite), side + ' ' + name + ' remains finite');
  }
  assert.ok(raised.InferiorAngle.distanceTo(rest.InferiorAngle) > 0.1,
    side + ' scapula visibly rotates with arm elevation');
  assert.ok(raised.Acromioclavicular.z > rest.Acromioclavicular.z,
    side + ' clavicle elevates its lateral end');
  assert.ok(raised.Sternoclavicular.distanceTo(rest.Sternoclavicular) < 1e-12,
    side + ' sternoclavicular origin remains fixed to the trunk');
  const length = pointSet => pointSet.Acromioclavicular.distanceTo(pointSet.Sternoclavicular);
  assert.ok(Math.abs(length(raised) - length(rest)) < 1e-10,
    side + ' clavicle length is preserved');
}
assert.throws(() => rig.pose('centre', 30), /Unknown shoulder side/);
assert.throws(() => createShoulderGirdle({THREE, stature: 0, floorZ, landmarks}), /requires THREE/);

console.log('shoulder-girdle: ok', {
  at90: high,
  leftScapulaTravel: rig.pose('left', 90).InferiorAngle.distanceTo(rig.pose('left', 0).InferiorAngle),
  rightScapulaTravel: rig.pose('right', 90).InferiorAngle.distanceTo(rig.pose('right', 0).InferiorAngle)
});
