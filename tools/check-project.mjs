#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'index.html', 'styles.css', 'package.json', 'src/core/scene.js',
  'src/fabric/body.js', 'src/fabric/vulvar-anatomy.js', 'src/fabric/parametric-body.js', 'src/fabric/body-parameters.js', 'src/fabric/geometry.js',
  'tools/test-body-parameters.mjs', 'docs/body-parameterization-plan.md',
  'src/fabric/drape.js', 'src/fabric/hosiery.js', 'src/fabric/studio.js',
  'src/fabric/main.js', 'src/fabric/fold-profile.js', 'src/fabric/soft-skin.js',
  'src/fabric/hand-rig.js', 'src/fabric/hand-motion.js', 'src/fabric/upper-body/sdf-hand.js',
  'src/fabric/upper-body/sdf-hand-rig.js', 'src/fabric/joints.js',
  'src/fabric/skeleton.js', 'src/fabric/muscles.js', 'src/fabric/follow.js',
  'tools/test-hand-rig.mjs', 'tools/test-hand-motion.mjs', 'tools/test-sdf-hand.mjs', 'tools/test-joints.mjs',
  'tools/test-hand-reach.mjs', 'tools/test-vulvar-anatomy.mjs', 'docs/vulvar-anatomy-generator.md',
  'tools/test-upper-body.mjs',
  'tools/test-inner-bridge.mjs', 'tools/export-inner-bridge-reference.mjs',
  'tools/compare-inner-bridge-reference.py', 'tools/requirements-inner-bridge-reference.txt',
  'docs/inner-bridge-reference-comparison.md', 'docs/upper-body.md',
  'THIRD_PARTY_NOTICES.md',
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
assert.match(body, /createVulvarAnatomy/);
assert.match(body, /vulvarAnatomy/);
const vulvar = fs.readFileSync(path.join(root, 'src/fabric/vulvar-anatomy.js'), 'utf8');
for (const name of ['generateMonsPubis', 'generateLabiaMajora', 'generateLabiaMinora',
  'generateClitoralHood', 'generateClitoris', 'generateUrethralMeatus', 'generateVaginalOpening']) {
  assert.match(vulvar, new RegExp('export function ' + name));
}
assert.match(vulvar, /reference-calibrated-radial-surface-v2/);
const vulvarTest = fs.readFileSync(path.join(root, 'tools/test-vulvar-anatomy.mjs'), 'utf8');
assert.match(vulvarTest, /degenerate triangle/);
const vulvarDoc = fs.readFileSync(path.join(root, 'docs/vulvar-anatomy-generator.md'), 'utf8');
assert.match(vulvarDoc, /sparse blend-shape deltas/);
assert.match(body, /createVulvarAnatomy/);
assert.match(body, /vulvarAnatomy/);
const vulvar = fs.readFileSync(path.join(root, 'src/fabric/vulvar-anatomy.js'), 'utf8');
for (const name of ['generateMonsPubis', 'generateLabiaMajora', 'generateLabiaMinora',
  'generateClitoralHood', 'generateClitoris', 'generateUrethralMeatus', 'generateVaginalOpening']) {
  assert.match(vulvar, new RegExp('export function ' + name));
}
assert.match(vulvar, /reference-calibrated-anatomical-patch-v1/);
assert.match(vulvar, /no source mesh vertices imported/);
const vulvarTest = fs.readFileSync(path.join(root, 'tools/test-vulvar-anatomy.mjs'), 'utf8');
assert.match(vulvarTest, /expected/);
assert.match(vulvarTest, /Number\.isFinite/);
const vulvarDoc = fs.readFileSync(path.join(root, 'docs/vulvar-anatomy-generator.md'), 'utf8');
assert.match(vulvarDoc, /FBX analysis/);

const parametricBody = fs.readFileSync(path.join(root, 'src/fabric/parametric-body.js'), 'utf8');
assert.match(parametricBody, /createParametricBody/);
assert.match(parametricBody, /userData\.bodySurface/);
assert.match(parametricBody, /table-driven cubic-Hermite parametric surface/);
assert.match(parametricBody, /profile: 'anatomical-inner-thigh-bridge-v2'/);
assert.match(parametricBody, /const REFERENCE_CM = 0\.04824121/);
assert.match(parametricBody, /const SCENE_UNITS_PER_METER = REFERENCE_CM \* 100/);
assert.match(parametricBody, /maximumDisplacementMeters:/);
assert.match(parametricBody, /maximumCentralBlendDisplacementMeters:/);

const bodyParameters = fs.readFileSync(path.join(root, 'src/fabric/body-parameters.js'), 'utf8');
assert.match(bodyParameters, /body-parameters-v1/);
assert.match(bodyParameters, /applyBodyParameterMorph/);
assert.match(bodyParameters, /DEFAULT_BODY_PARAMETERS/);

const parameterPlan = fs.readFileSync(path.join(root, 'docs/body-parameterization-plan.md'), 'utf8');
assert.match(parameterPlan, /Acceptance criteria/);
assert.match(parameterPlan, /Default is a strict no-op/);

const main = fs.readFileSync(path.join(root, 'src/fabric/main.js'), 'utf8');
assert.match(main, /loadBodySurfaceData/);
assert.match(main, /createBody/);
assert.match(main, /bodyParameters/);
assert.match(html, /id="bodyParameterControls"/);
assert.match(html, /id="bodyParametersApply"/);
assert.match(html, /id="bodyParametersExport"/);
assert.match(html, /id="bodyParametersImport"/);
assert.match(main, /bodyParameterSnapshot/);
assert.match(main, /createHandRig/);
assert.match(main, /createHandMotionController/);
assert.match(main, /handMotion\.step\(dt\);\s*joints\.update\(\)/);
assert.match(main, /hands: upper\.hands, handRig/);
assert.match(main, /handMotion\.setGesture/);
const handRigSource = fs.readFileSync(path.join(root, 'src/fabric/hand-rig.js'), 'utf8');
assert.match(handRigSource, /jointPositions/);
const sdfHandRig = fs.readFileSync(path.join(root, 'src/fabric/upper-body/sdf-hand-rig.js'), 'utf8');
assert.match(sdfHandRig, /currentMatrices/);
assert.match(sdfHandRig, /jointPositions/);
const jointsSource = fs.readFileSync(path.join(root, 'src/fabric/joints.js'), 'utf8');
assert.match(jointsSource, /HAND_DIGITS/);
assert.match(jointsSource, /ShoulderReach/);
assert.match(jointsSource, /ShoulderRotation/);
assert.match(jointsSource, /side \+ cap \+ suffix/);
assert.match(jointsSource, /handRig\?\.jointPositions/);
const handReachTest = fs.readFileSync(path.join(root, 'tools/test-hand-reach.mjs'), 'utf8');
assert.match(handReachTest, /anterior belly region/);
assert.match(handReachTest, /anterior chest region/);
assert.match(handReachTest, /hand-reach-report\.json/);

const upperBody = fs.readFileSync(path.join(root, 'src/fabric/upper-body/upper-body.js'), 'utf8');
assert.match(upperBody, /shoulderMuscle/);
assert.match(upperBody, /armStart/);
assert.match(upperBody, /wristFrame/);
assert.match(upperBody, /wristBoundary/);
assert.match(upperBody, /handGeometry: 'separate-sdf'/);
assert.doesNotMatch(main, /runtime-capture|createProceduralLowerBody|createUpperBody|createHeadAndArms/i);

const softSkin = fs.readFileSync(path.join(root, 'src/fabric/soft-skin.js'), 'utf8');
assert.match(softSkin, /export function createSoftSkin/);
assert.match(html, /id="skinFirmness"/);
assert.match(html, /id="handGesture"/);
assert.match(html, /id="handFingerSliders"/);
assert.match(html, /id="handWristRoll"/);

const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
assert.match(readme, /garment construction|apparel fitting/i);
assert.match(readme, /## Articulated hands/);
assert.match(readme, /## Joints/);

const bodyDataPath = path.join(root, 'body-surface-data.json');
if (fs.existsSync(bodyDataPath)) {
  const bodyData = JSON.parse(fs.readFileSync(bodyDataPath, 'utf8'));
  assert.equal(bodyData.schema, 'body-surface-data-v1');
}
console.log('Project structure and neutral parametric apparel-model checks passed.');