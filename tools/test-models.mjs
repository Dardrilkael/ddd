#!/usr/bin/env node
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {MODELS, selectedModel, validateModel} from '../src/fabric/models.js';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';

// Upper-body output recorded before profiles became injectable.
const BASELINE = '16c5b19e6492065e7a08445201a23c75641b7de9180ef8aaf1cc5406120280ca';
const hash = geometry => createHash('sha256')
  .update(Array.from(geometry.attributes.position.array, v => v.toFixed(5)).join())
  .update(Array.from(geometry.index.array).join())
  .digest('hex');

MODELS.forEach(validateModel);
const female = selectedModel('');
assert.equal(female.id, 'female-base');
assert.equal(selectedModel('?model=default'), female);
assert.equal(hash(createUpperBodyGeometry()), BASELINE);

// Synthetic test-only variant: 4% deeper and wider trunk.
const wide = {...female, id: 'test-wide', upper: {...female.upper,
  TRUNK: female.upper.TRUNK.map(([f, depth, ...radii]) => [f, depth, ...radii.map(r => r * 1.04)])}};
validateModel(wide);
assert.notEqual(hash(createUpperBodyGeometry({profile: wide.upper})), BASELINE);
// Building another model must not leak into the next one.
assert.equal(hash(createUpperBodyGeometry({profile: female.upper})), BASELINE);
assert.throws(() => validateModel({...female, upper: {...female.upper, ARM: []}}), /ARM/);
console.log('Model tests passed.');
