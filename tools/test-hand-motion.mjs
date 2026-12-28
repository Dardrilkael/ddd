import assert from 'node:assert/strict';
import {createHandMotionController} from '../src/fabric/hand-motion.js';

function makeRig() {
  return {calls: [], pose(value) { this.calls.push(structuredClone(value)); }};
}
function run(controller, seconds, rate) {
  const count = Math.round(seconds * rate);
  for (let i = 0; i < count; i++) controller.step(1 / rate);
}

const rig = makeRig();
const hands = createHandMotionController(rig);
assert.deepEqual(hands.digits, ['index', 'middle', 'ring', 'little', 'thumb']);

hands.setGesture('right', 'fist');
run(hands, 0.9, 60);
let right = hands.snapshot('right');
let left = hands.snapshot('left');
assert.ok(right.digits.middle[0] > 1, 'right middle finger closes');
assert.ok(right.digits.middle[1] > right.digits.middle[2], 'proximal joint leads the fingertip');
assert.equal(left.digits.middle[0], 0, 'left hand remains independent');

hands.setGesture('right', 'point');
run(hands, 0.8, 60);
right = hands.snapshot('right');
assert.ok(right.digits.index[0] < 0.04, 'point gesture keeps the index extended');
assert.ok(right.digits.ring[0] > 0.8, 'point gesture curls the remaining fingers');

hands.setGesture('right', 'wave');
run(hands, 0.52, 60);
const wavePoseA = hands.snapshot('right').digits.index[0];
run(hands, 0.18, 60);
const wavePoseB = hands.snapshot('right').digits.index[0];
assert.ok(Math.abs(wavePoseA - wavePoseB) > 0.015, 'open-wave gesture animates the fingers');

hands.setFinger('left', 'thumb', {mcp: 0.62, pip: 0.43, dip: 0.24});
run(hands, 0.7, 60);
left = hands.snapshot('left');
assert.ok(Math.abs(left.digits.thumb[0] - 0.62) < 0.01, 'individual digit input reaches its target');
assert.ok(Math.abs(left.digits.thumb[1] - 0.43) < 0.01, 'individual joint input is retained');

hands.relax('both');
hands.setContact('right', {strength: 1, across: 0.69, twist: 0.8});
run(hands, 0.6, 60);
right = hands.snapshot('right');
assert.ok(right.digits.little[0] > right.digits.middle[0], 'localized pull affects the nearby digit more');
assert.ok(right.wrist.flex > 0.02, 'pull also loads the wrist');
assert.equal(hands.snapshot('left').digits.little[0], 0, 'contact is isolated to one side');

hands.releaseContact('right');
run(hands, 1.1, 60);
right = hands.snapshot('right');
assert.ok(right.digits.little[0] < 0.01, 'released contact returns the hand to its base gesture');
assert.ok(Math.abs(right.wrist.flex) < 0.01, 'wrist settles after release');

function settledAt(rate) {
  const testRig = makeRig();
  const controller = createHandMotionController(testRig);
  controller.setGesture('both', 'fist');
  run(controller, 1.2, rate);
  return controller.snapshot('right');
}
const at30 = settledAt(30), at60 = settledAt(60), at120 = settledAt(120);
for (const digit of hands.digits) for (let joint = 0; joint < 3; joint++) {
  assert.ok(Math.abs(at30.digits[digit][joint] - at60.digits[digit][joint]) < 0.003,
    '30/60 Hz response agrees for ' + digit);
  assert.ok(Math.abs(at60.digits[digit][joint] - at120.digits[digit][joint]) < 0.003,
    '60/120 Hz response agrees for ' + digit);
}

assert.ok(rig.calls.length > 0, 'controller forwards changed poses to the mesh rig');
assert.throws(() => hands.setGesture('right', 'unknown'), /Unknown hand gesture/);
assert.throws(() => hands.setFinger('right', 'pinky', 1), /Unknown hand digit/);
assert.equal(hands.step(0), false, 'zero time does not advance the solver');
console.log('hand-motion controller tests passed.');
