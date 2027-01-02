import assert from 'node:assert/strict';
import {createFixedStep} from '../src/core/fixed-step.js';

const run = (fps, seconds) => {
  const clock = createFixedStep();
  let steps = 0;
  for (let i = 0; i < fps * seconds; i++) steps += clock.take(1 / fps);
  return steps;
};
for (const fps of [15, 24, 30, 60, 90, 144]) {
  assert.ok(Math.abs(run(fps, 10) - 600) <= 1, `${fps} FPS runs 60 steps a second`);
}
// Slower than 15 FPS: never more than four steps a frame, and no growing debt.
const slow = createFixedStep();
assert.equal(slow.take(2), 4, 'a long stall is capped');
assert.equal(slow.take(1 / 60), 1, 'the dropped time is not made up later');
console.log('Fixed-step clock tests passed.');
