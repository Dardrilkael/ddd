#!/usr/bin/env node
/**
 * Compare the profile tables regenerated from the GLB with the checked-in
 * runtime tables. This catches stale or hand-edited measurements in CI.
 *
 *   node tools/compare-reference-profiles.mjs generated.mjs src/fabric/upper-body/profiles.js
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [generatedPath, committedPath] = process.argv.slice(2);
if (!generatedPath || !committedPath) {
  throw new Error('Usage: node tools/compare-reference-profiles.mjs generated.mjs committed.js');
}
const load = file => import(pathToFileURL(path.resolve(file)).href);
const [generated, committed] = await Promise.all([load(generatedPath), load(committedPath)]);
// These tables define the upper torso, shoulder and arm. The head profile
// has a separate calibration path and is intentionally outside this check.
const tables = ['LANDMARKS', 'TRUNK', 'ARM', 'SHOULDER'];
const tolerance = 1e-5;

function compare(name, source, target, location = name) {
  if (typeof source === 'number' || typeof target === 'number') {
    assert.equal(typeof source, 'number', location + ': source is not numeric');
    assert.equal(typeof target, 'number', location + ': committed value is not numeric');
    const error = Math.abs(source - target);
    assert.ok(error <= tolerance, location + ': profile differs by ' + error);
    return;
  }
  if (Array.isArray(source) || Array.isArray(target)) {
    assert.ok(Array.isArray(source) && Array.isArray(target), location + ': array shape mismatch');
    assert.equal(source.length, target.length, location + ': array length mismatch');
    source.forEach((value, index) => compare(name, value, target[index], location + '[' + index + ']'));
    return;
  }
  if (source && typeof source === 'object' || target && typeof target === 'object') {
    assert.ok(source && target && typeof source === 'object' && typeof target === 'object',
      location + ': object shape mismatch');
    const a = Object.keys(source).sort(), b = Object.keys(target).sort();
    assert.deepEqual(a, b, location + ': object keys mismatch');
    for (const key of a) compare(name, source[key], target[key], location + '.' + key);
    return;
  }
  assert.equal(source, target, location + ': value mismatch');
}

for (const name of tables) {
  assert.ok(name in generated, 'generated profile missing ' + name);
  assert.ok(name in committed, 'committed profile missing ' + name);
  compare(name, generated[name], committed[name]);
}
console.log('GLB-generated profile tables match checked-in runtime data (' + tables.join(', ') + ').');
