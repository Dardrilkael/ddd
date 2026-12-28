#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'index.html', 'styles.css', 'package.json', 'src/core/scene.js',
  'src/fabric/body.js', 'src/fabric/parametric-body.js', 'src/fabric/geometry.js',
  'src/fabric/drape.js', 'src/fabric/hosiery.js', 'src/fabric/studio.js',
  'src/fabric/main.js', 'src/fabric/fold-profile.js', 'src/fabric/soft-skin.js',
  'src/fabric/hand-rig.js', 'tools/test-hand-rig.mjs',
  'tools/test-geometry.mjs', 'tools/test-soft-skin.mjs', 'tools/test-body-surface.mjs',
  'tools/test-browser.mjs'
];
for (const relative of required) {
  assert.ok(fs.existsSync(path.join(root, relative)), 'Missing project file: ' + relative);
}

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.match(html, /Cloth &amp; Form Studio/);
assert.doesNotMatch(html, /topSize|Anatomy editor/i);
assert.match(html, /FABRIC SIMULATION/);

const body = fs.readFileSync(path.join(root, 'src/fabric/body.js'), 'utf8');
assert.match(body, /createParametricBody/);
assert.doesNotMatch(body, /marchingTetrahedra|lowerBodyDistance|signed-distance field/i);

const parametricBody = fs.readFileSync(path.join(root, 'src/fabric/parametric-body.js'), 'utf8');
assert.match(parametricBody, /createParametricBody/);
assert.match(parametricBody, /userData\.bodySurface/);
assert.match(parametricBody, /table-driven cubic-Hermite parametric surface/);
assert.match(parametricBody, /profile: 'anatomical-inner-thigh-landmarks-v2'/);
assert.match(parametricBody, /centralRegion: 'continuous neutral surface with blended anterior and posterior pelvic transitions'/);
assert.match(parametricBody, /localizedFeatureAmplitudeMeters:\s*0/);
assert.match(parametricBody, /maximumLocalizedFeatureDisplacementMeters:\s*0/);
assert.doesNotMatch(parametricBody, /localizedFeatureContour|landmarkProfile/i);

const main = fs.readFileSync(path.join(root, 'src/fabric/main.js'), 'utf8');
assert.match(main, /loadBodySurfaceData/);
assert.match(main, /createBody/);
assert.match(main, /createHandRig/);
assert.doesNotMatch(main, /runtime-capture|createProceduralLowerBody|createUpperBody|createHeadAndArms/i);

const softSkin = fs.readFileSync(path.join(root, 'src/fabric/soft-skin.js'), 'utf8');
assert.match(softSkin, /export function createSoftSkin/);
assert.match(html, /id="skinFirmness"/);

const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
assert.match(readme, /garment construction|apparel fitting/i);

const bodyDataPath = path.join(root, 'body-surface-data.json');
if (fs.existsSync(bodyDataPath)) {
  const bodyData = JSON.parse(fs.readFileSync(bodyDataPath, 'utf8'));
  assert.equal(bodyData.schema, 'body-surface-data-v1');
}
console.log('Project structure and neutral parametric apparel-model checks passed.');
