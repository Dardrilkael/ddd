#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = ['index.html','styles.css','package.json','src/core/scene.js','src/fabric/body.js','src/fabric/geometry.js','src/fabric/drape.js','src/fabric/hosiery.js','src/fabric/studio.js','src/fabric/main.js','src/fabric/fold-profile.js','tools/test-geometry.mjs','tools/test-browser.mjs'];
for (const relative of required) assert.ok(fs.existsSync(path.join(root, relative)), 'Missing project file: ' + relative);
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.match(html, /Cloth &amp; Form Studio/);
assert.doesNotMatch(html, /topSize|Anatomy editor/i);
assert.match(html, /FABRIC SIMULATION/);
const body = fs.readFileSync(path.join(root, 'src/fabric/body.js'), 'utf8');
assert.doesNotMatch(body, /glute|cleft|nipple|areola|genital|vulva|penis|clitoris/i);
const main = fs.readFileSync(path.join(root, 'src/fabric/main.js'), 'utf8');
assert.doesNotMatch(main, /runtime-capture|createUpperBody|createHeadAndArms/i);
console.log('Project structure and neutral-purpose checks passed.');
