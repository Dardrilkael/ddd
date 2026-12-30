#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {createUpperBodyGeometry, createNeckCapGeometry, attachUpperBody, readTorsoSeam,
  COLUMNS, DEFAULT_FLOOR_Z, DEFAULT_STATURE, createHeadGeometry} from '../src/fabric/upper-body/upper-body.js';
import {ARM, HEAD, LANDMARKS as L, SHOULDER, TRUNK} from '../src/fabric/upper-body/profiles.js';
import {createCurve} from '../src/fabric/upper-body/spline.js';
import {applyBodyParameterMorph} from '../src/fabric/body-parameters.js';
import {findSelfIntersections} from './surface-checks.mjs';

const vector = (attribute, i) => new THREE.Vector3().fromBufferAttribute(attribute, i);

// The supplied GLB provides proximal humeral, clavicle and acromion landmarks.
assert.ok(L.clavicleX < L.acromionX && L.acromionX < L.shoulderJointX,
  'clavicle, acromion and humeral landmarks remain in anatomical order');
assert.ok(L.clavicle < L.acromion && L.acromion > L.shoulderJoint,
  'measured clavicle/acromion heights define the shoulder roof');

// Dense reference sections carry the shoulder-root taper into the arm profile.
assert.ok(ARM[0][0] > 0.0028 && ARM[0][0] < 0.0031,
  'first shoulder-root sample is near 2% upper-arm length');
assert.ok(ARM[1][0] > ARM[0][0] && ARM[5][0] > ARM[4][0], 'proximal arm stations are ordered');
assert.ok(ARM[0][2] > ARM[0][3] * 1.2,
  'measured shoulder profile preserves anterior fullness over the posterior radius');
assert.ok(ARM.length >= 25, 'dense proximal shoulder and arm stations are retained');
assert.equal(SHOULDER.length, 26, 'combined shoulder surface has 26 measured axial stations');
assert.ok(SHOULDER.every(row => row.length === 75 && row.every(Number.isFinite)
  && row.slice(3).every(radius => radius > 0)),
'combined shoulder profile stores 72 finite positive radial samples and centre offsets');
assert.ok(SHOULDER.every((row, i) => i === 0 || row[0] > SHOULDER[i - 1][0]),
'shoulder surface axial stations are strictly increasing');
assert.ok(SHOULDER[0][1] < -0.008 && SHOULDER[0][2] > 0,
'proximal shoulder profile preserves its measured medial/anterior centre offset');
assert.ok(SHOULDER[8].slice(3).some(radius => radius > 0.055),
'proximal shoulder contour retains the measured outer deltoid reach');
assert.equal(TRUNK.length, 23, 'trunk profile has dense shoulder/neck height stations');
assert.ok(TRUNK.every(row => row.length === 27 && row.every(Number.isFinite)
  && row.slice(2).every(radius => radius > 0)),
'trunk profile contains 25 measured half-ring radii at 7.5-degree intervals');
assert.equal(HEAD.length, 31, 'head profile has dense height stations');
assert.ok(HEAD.every(row => row.length === 27 && row.every(Number.isFinite)
  && row.slice(2).every(radius => radius > 0)),
'head profiles contain a centreline offset and 25 positive radial samples');
assert.ok(HEAD[0][1] > 0 && HEAD[0][1] > HEAD.at(-1)[1],
  'head centreline follows the measured forward jaw lean and posterior return');


function checkTopology(geometry, label) {
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
  const index = geometry.index.array;
  assert.ok([...p.array, ...n.array].every(Number.isFinite), label + ': non-finite data');
  for (let i = 0; i < n.count; i++) assert.ok(Math.abs(vector(n, i).length() - 1) < 1e-4, label + ': normal ' + i);

  const directed = new Set(), used = new Set(index);
  let volume = 0;
  // Measure from the seam plane so the open bottom contributes no volume.
  const origin = new THREE.Vector3(0, 0, p.getZ(0));
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => vector(p, index[i + k]));
    const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
    assert.ok(area > 1e-9, label + ': degenerate triangle ' + i / 3);
    volume += a.clone().sub(origin).dot(b.clone().sub(origin).cross(c.clone().sub(origin))) / 6;
    for (let k = 0; k < 3; k++) {
      const key = index[i + k] + ':' + index[i + (k + 1) % 3];
      assert.ok(!directed.has(key), label + ': non-manifold or flipped edge ' + key);
      directed.add(key);
    }
  }
  assert.equal(used.size, p.count, label + ': unused vertices');
  const boundary = new Map();
  let edges = 0;
  for (const key of directed) {
    const [a, b] = key.split(':').map(Number);
    if (!directed.has(b + ':' + a)) { boundary.set(a, b); edges++; } else if (a < b) edges++;
  }
  // Exactly two boundary loops (seam and neck) and no handles or extra shells.
  const loops = [];
  const pending = new Set(boundary.keys());
  while (pending.size) {
    const loop = [];
    for (let v = pending.values().next().value; pending.delete(v); v = boundary.get(v)) loop.push(v);
    loops.push(loop.sort((a, b) => a - b));
  }
  const neck = [...geometry.userData.bodySurface.neckRing].sort((a, b) => a - b);
  assert.deepEqual(loops.sort((a, b) => a[0] - b[0]), [Array.from({length: COLUMNS}, (_, i) => i), neck],
    label + ': boundary loops');
  assert.equal(p.count - edges + index.length / 3, 0, label + ': Euler characteristic');
  // The neck cap runs every rim edge in the opposite direction.
  const cap = createNeckCapGeometry(geometry).index.array;
  const rim = geometry.userData.bodySurface.neckRing;
  for (let i = 0; i < cap.length; i += 3) {
    const from = rim[cap[i + 1] - 1], to = rim[cap[i + 2] - 1];
    assert.ok(directed.has(to + ':' + from), label + ': neck cap winding');
  }
  const capGeometry = createNeckCapGeometry(geometry), c = capGeometry.getAttribute('position');
  for (let i = 0; i < cap.length; i += 3) {
    const [a, b, d] = [0, 1, 2].map(k => vector(c, cap[i + k]));
    volume += a.sub(origin).dot(b.sub(origin).cross(d.sub(origin))) / 6;
  }
  const H = geometry.userData.bodySurface.stature;
  assert.ok(volume > 0.0015 * H ** 3 && volume < 0.03 * H ** 3, label + ': surface is inside out or collapsed (' + volume + ')');
  const intersections = findSelfIntersections(p, index);
  if (intersections.length) {
    console.log(label + ' self-intersection samples: ' + JSON.stringify(intersections.slice(0, 12)));
  }
  assert.equal(intersections.length, 0, label + ': self-intersection');
}

function checkShape(geometry) {
  const {stature: H, floorZ, landmarks} = geometry.userData.bodySurface;
  const p = geometry.getAttribute('position');
  const points = Array.from({length: p.count}, (_, i) => [p.getX(i) / H, p.getY(i) / H, (p.getZ(i) - floorZ) / H]);
  const within = (value, min, max, label) =>
    assert.ok(value >= min && value <= max, label + ' = ' + value.toFixed(4) + ' outside ' + min + '..' + max);
  const bodyMinimumHeight = Math.min(...points.map(q => q[2]));
  const wristCenterHeight = (landmarks.wrist[2] - floorZ) / H;
  const elbowAlongArm = new THREE.Vector3(...landmarks.elbow)
    .sub(new THREE.Vector3(...landmarks.shoulderOrigin))
    .dot(new THREE.Vector3(...landmarks.armAxis)) / H;
  assert.ok(Math.abs(elbowAlongArm - L.elbow) < 1e-6,
    'measured elbow station remains anchored on the upper-arm axis');
  assert.ok(bodyMinimumHeight <= wristCenterHeight
    && wristCenterHeight - bodyMinimumHeight < 0.015,
  'parametric forearm terminates at the wrist rather than extending into the hand');
  assert.equal(landmarks.armTermination, 'capped-at-wrist');
  assert.equal(landmarks.handGeometry, 'separate-sdf');
  assert.equal(landmarks.hands, undefined, 'old rendered palm/finger mesh is absent');
  // The measured shoulder section blends into the humeral head without a generic radial bump.
  within(2 * Math.max(...points.filter(q => q[2] > 0.74).map(q => q[0])), 0.215, 0.29, 'shoulder breadth including deltoid mass (H)');
  const {shoulderLoftEndH, deltoidStationH} = geometry.userData.bodySurface;
  within(shoulderLoftEndH, L.elbow * 0.40, L.elbow * 0.44,
    'rounded shoulder loft continues into the proximal upper arm (H)');
  within(deltoidStationH, ARM[4][0] - 1e-6, ARM[4][0] + 1e-6,
    'shoulder bridge crown uses the first measured humeral-head section (H)');
  within(Math.max(...points.map(q => q[2])), L.neckTop - 1e-6, L.neckTop + 1e-6, 'neck height (H)');
  // Waist-to-shoulder midline must follow the measured front and back radii.
  for (const [f, centre, front, ...rest] of TRUNK.filter(r => r[0] >= 0.62 && r[0] <= 0.745)) {
    const near = points.filter(q => Math.abs(q[0]) < 1e-6 && Math.abs(q[2] - f) < 0.002);
    const ys = near.map(q => q[1]);
    within(Math.max(...ys) - Math.min(...ys), front + rest.at(-1) - 0.004, front + rest.at(-1) + 0.004,
      'midline depth at ' + f);
  }
  assert.equal(landmarks.digits.length, 5);
  for (const digit of landmarks.digits) assert.ok(digit.tip[0] > 0, digit.name + ' tip side');
  const middle = landmarks.digits.find(d => d.name === 'middle').tip[2];
  for (const digit of landmarks.digits) assert.ok(digit.tip[2] >= middle - 1e-9, 'middle finger is longest');

  // Every vertex has a mirror partner (holds for the symmetric standalone model).
  const key = q => q.map(v => Math.round(v * 1e5) + 0).join();
  const keys = new Set(points.map(key));
  for (const q of points) assert.ok(keys.has(key([-q[0], q[1], q[2]])), 'asymmetric vertex ' + q);
}

// Interpolation stays inside each table interval (no spline overshoot).
for (const table of [TRUNK, ARM]) {
  const curve = createCurve(table);
  for (let i = 0; i + 1 < table.length; i++) {
    for (let c = 1; c < table[0].length; c++) {
      const [lo, hi] = [table[i][c], table[i + 1][c]].sort((a, b) => a - b);
      for (let k = 0; k <= 20; k++) {
        const value = curve(table[i][0] + (table[i + 1][0] - table[i][0]) * k / 20, c);
        assert.ok(value >= lo - 1e-9 && value <= hi + 1e-9, 'spline overshoot');
      }
    }
  }
}

const standalone = createUpperBodyGeometry();
const headGeometry = createHeadGeometry(standalone);
const headPosition = headGeometry.getAttribute('position');
assert.ok([...headPosition.array].every(Number.isFinite), 'head loft contains only finite positions');
assert.equal(headGeometry.userData.bodySurface.kind, 'head-reference-loft');
assert.equal(headGeometry.userData.bodySurface.radialSamples, 25);
assert.ok(headGeometry.boundingBox.max.z - headGeometry.boundingBox.min.z
  > DEFAULT_STATURE * 0.12, 'head loft retains the reference cranium height');
assert.ok(headGeometry.boundingBox.max.x - headGeometry.boundingBox.min.x
  > DEFAULT_STATURE * 0.07, 'head loft retains measured jaw/cranium breadth');
assert.ok(headGeometry.index.count > COLUMNS * 31 * 6,
  'head loft includes the measured ring stack and crown');
for (let i = 0; i < headGeometry.index.count; i += 3) {
  const [a, b, c] = [0, 1, 2].map(k => vector(headPosition, headGeometry.index.getX(i + k)));
  assert.ok(b.clone().sub(a).cross(c.clone().sub(a)).length() > 1e-9,
    'head loft has no degenerate triangles');
}
const shapedHead = createHeadGeometry(standalone, THREE, {
  headWidth: 1.2, headDepth: 0.9, headHeight: 1.1
});
const defaultHeadWidth = headGeometry.boundingBox.max.x - headGeometry.boundingBox.min.x;
const shapedHeadWidth = shapedHead.boundingBox.max.x - shapedHead.boundingBox.min.x;
const defaultHeadDepth = headGeometry.boundingBox.max.y - headGeometry.boundingBox.min.y;
const shapedHeadDepth = shapedHead.boundingBox.max.y - shapedHead.boundingBox.min.y;
const defaultHeadHeight = headGeometry.boundingBox.max.z - headGeometry.boundingBox.min.z;
const shapedHeadHeight = shapedHead.boundingBox.max.z - shapedHead.boundingBox.min.z;
assert.ok(shapedHeadWidth > defaultHeadWidth * 1.12, 'headWidth should widen the measured head loft');
assert.ok(shapedHeadDepth < defaultHeadDepth * 0.95, 'headDepth should reduce the measured head depth');
assert.ok(shapedHeadHeight > defaultHeadHeight * 1.09, 'headHeight should lengthen the measured head loft');
const standalonePositions = standalone.getAttribute('position');
const base = standalone.userData.bodySurface.neckRing;
for (let i = 0; i < base.length; i++) {
  const j = i * 3, index = base[i];
  assert.deepEqual(
    [...shapedHead.getAttribute('position').array.slice(j, j + 3)],
    [standalonePositions.getX(index), standalonePositions.getY(index), standalonePositions.getZ(index)],
    'head shape controls must preserve the neck attachment ring'
  );
}
shapedHead.dispose();
headGeometry.dispose();
checkTopology(standalone, 'standalone');
checkShape(standalone);
assert.ok(Math.abs(standalone.userData.bodySurface.shoulderPoseTrim - 0.12) < 1e-8,
  '12-degree rest pose retains the full 12% proximal lateral clearance trim');
const referencePose = createUpperBodyGeometry({abductionDegrees: 43});
assert.ok(Math.abs(referencePose.userData.bodySurface.shoulderPoseTrim) < 1e-8,
  '43-degree GLB comparison pose disables the low-abduction clearance trim');
referencePose.dispose();
assert.equal(standalone.userData.bodySurface.shoulderMuscle, 1,
  'the default shoulder cap uses the full reference-calibrated mass');

// The shoulder morph changes only the surface shape, never the mesh topology.
// A zero value is useful for A/B comparison and leaves the hand registration intact.
const flatShoulders = createUpperBodyGeometry({shoulderMuscle: 0});
assert.equal(flatShoulders.userData.bodySurface.shoulderMuscle, 0);
assert.equal(flatShoulders.getAttribute('position').count, standalone.getAttribute('position').count);
assert.deepEqual(Array.from(flatShoulders.index.array), Array.from(standalone.index.array),
  'shoulder muscle control must preserve manifold topology');
const shoulderPositions = standalone.getAttribute('position');
const flatPositions = flatShoulders.getAttribute('position');
const shoulderLandmarks = standalone.userData.bodySurface.landmarks;
const shoulderOrigin = new THREE.Vector3(...shoulderLandmarks.shoulderOrigin);
const shoulderAxis = new THREE.Vector3(...shoulderLandmarks.armAxis);
let maximumShoulderDelta = 0, maximumDeltaStation = 0, changedShoulderVertices = 0;
for (let i = 0; i < shoulderPositions.count; i++) {
  const point = vector(shoulderPositions, i);
  const delta = point.distanceTo(vector(flatPositions, i));
  if (delta > 1e-8) changedShoulderVertices++;
  if (delta > maximumShoulderDelta) {
    maximumShoulderDelta = delta;
    maximumDeltaStation = point.clone().sub(shoulderOrigin).dot(shoulderAxis) / DEFAULT_STATURE;
  }
}
assert.ok(changedShoulderVertices > 10, 'GLB profile blend affects a connected shoulder patch');
assert.ok(maximumShoulderDelta > DEFAULT_STATURE * 0.0005
  && maximumShoulderDelta < DEFAULT_STATURE * 0.0140,
'measured shoulder correction remains meaningful after loft sampling and fairing ('
  + (maximumShoulderDelta / DEFAULT_STATURE).toFixed(5) + ' H)');
assert.ok(maximumDeltaStation > -0.04 && maximumDeltaStation < 0.08,
  'shoulder correction stays around the humeral head');
const flatLandmarks = flatShoulders.userData.bodySurface.landmarks;
assert.ok(new THREE.Vector3(...flatLandmarks.wrist).distanceTo(
  new THREE.Vector3(...shoulderLandmarks.wrist)) < 1e-8,
'wrist registration is independent of the shoulder profile blend');
assert.ok(new THREE.Vector3(...flatLandmarks.digits[1].tip).distanceTo(
  new THREE.Vector3(...shoulderLandmarks.digits[1].tip)) < 1e-8,
'finger landmarks are independent of the shoulder profile blend');
assert.throws(() => createUpperBodyGeometry({shoulderMuscle: -0.1}), RangeError,
  'negative shoulder muscle factors are rejected');
flatShoulders.dispose();

// Compare the reference-matched shoulder profile against a stronger correction blend.
// Both variants retain identical topology and all distal registration landmarks.
const fullShoulders = createUpperBodyGeometry({shoulderMuscle: 1.5});
assert.equal(fullShoulders.getAttribute('position').count, standalone.getAttribute('position').count);
assert.deepEqual(Array.from(fullShoulders.index.array), Array.from(standalone.index.array),
  'shoulder proportion correction must preserve topology');
const fullPositions = fullShoulders.getAttribute('position');
let defaultVsFull = 0;
for (let i = 0; i < shoulderPositions.count; i++) {
  defaultVsFull = Math.max(defaultVsFull,
    vector(shoulderPositions, i).distanceTo(vector(fullPositions, i)));
}
assert.ok(defaultVsFull > DEFAULT_STATURE * 0.00015,
  'the 1.5x shoulder control visibly increases the measured profile correction');
const fullLandmarks = fullShoulders.userData.bodySurface.landmarks;
for (const key of ['shoulderOrigin', 'elbow', 'wrist']) {
  assert.ok(new THREE.Vector3(...fullLandmarks[key]).distanceTo(
    new THREE.Vector3(...shoulderLandmarks[key])) < 1e-8,
  key + ' remains fixed when shoulder volume changes');
}
fullShoulders.dispose();

// Clavicle and scapular relief is a separate, topology-preserving torso layer.
// Turning it off must leave the arm, wrist and SDF hand landmarks unchanged.
const noShoulderRelief = createUpperBodyGeometry({shoulderRelief: 0});
assert.equal(noShoulderRelief.userData.bodySurface.shoulderRelief, 0);
assert.equal(standalone.userData.bodySurface.shoulderRelief, 1);
assert.equal(noShoulderRelief.getAttribute('position').count, standalone.getAttribute('position').count);
assert.deepEqual(Array.from(noShoulderRelief.index.array), Array.from(standalone.index.array),
  'clavicle/scapula relief must preserve the upper-body topology');
const reliefPositions = standalone.getAttribute('position');
const noReliefPositions = noShoulderRelief.getAttribute('position');
const armStart = standalone.userData.bodySurface.armStart;
const reliefShoulder = new THREE.Vector3(...shoulderLandmarks.shoulderOrigin);
const reliefAxis = new THREE.Vector3(...shoulderLandmarks.armAxis);
let reliefMaximum = 0, reliefVertices = 0, distalReliefVertices = 0;
for (let i = 0; i < reliefPositions.count; i++) {
  const point = vector(reliefPositions, i);
  const delta = point.distanceTo(vector(noReliefPositions, i));
  if (delta <= 1e-8) continue;
  reliefVertices++;
  reliefMaximum = Math.max(reliefMaximum, delta);
  if (i >= armStart && point.clone().sub(reliefShoulder).dot(reliefAxis) / DEFAULT_STATURE > 0.13) {
    distalReliefVertices++;
  }
}
assert.ok(reliefVertices > 20, 'clavicle and scapular relief affect the torso surface');
assert.ok(reliefMaximum > DEFAULT_STATURE * 0.0005
  && reliefMaximum < DEFAULT_STATURE * 0.0045,
'clavicle/scapula offsets stay shallow and bounded');
assert.equal(distalReliefVertices, 0,
  'the fairing transition leaves the mid-upper arm, forearm and wrist unchanged');
const reliefLandmarks = noShoulderRelief.userData.bodySurface.landmarks;
for (const key of ['shoulderOrigin', 'elbow', 'wrist']) {
  assert.ok(new THREE.Vector3(...reliefLandmarks[key]).distanceTo(
    new THREE.Vector3(...shoulderLandmarks[key])) < 1e-8,
  key + ' is unchanged by torso relief');
}
assert.ok(new THREE.Vector3(...reliefLandmarks.digits[1].tip).distanceTo(
  new THREE.Vector3(...shoulderLandmarks.digits[1].tip)) < 1e-8,
'middle finger registration is unchanged by torso relief');
assert.throws(() => createUpperBodyGeometry({shoulderRelief: -0.1}), RangeError,
  'negative shoulder relief factors are rejected');
noShoulderRelief.dispose();

const scaled = createUpperBodyGeometry({stature: DEFAULT_STATURE * 1.2, floorZ: -6});
checkShape(scaled);
assert.equal(scaled.index.count, standalone.index.count);
assert.equal(createNeckCapGeometry(standalone).index.count, COLUMNS * 3);

/** A studio-space 169 x 101 grid shaped like a torso whose top ring tapers and leans. */
function syntheticTorso(f) {
  const H = DEFAULT_STATURE, topZ = DEFAULT_FLOOR_Z + f * H, curve = createCurve(TRUNK);
  const positions = [], indices = [];
  for (let row = 0; row <= 100; row++) {
    const z = topZ - 0.008 * (100 - row);
    for (let c = 0; c <= COLUMNS; c++) {
      const u = 2 * c / COLUMNS - 1, m = Math.abs(u);
      const angle = Math.sign(u) * (m < 0.32 ? m / 0.32 * 0.26 : 0.26 + (m - 0.32) / 0.68 * (Math.PI - 0.26));
      const grow = 1 + 0.15 * (z - topZ);
      positions.push(curve(f, 8) * H * 1.06 * grow * Math.sin(angle),
        curve(f, 2) * H * 0.94 * grow * Math.cos(angle) + 0.03, z);
    }
  }
  for (let row = 0; row < 100; row++) {
    for (let c = 0; c < COLUMNS; c++) {
      const a = row * (COLUMNS + 1) + c, b = a + COLUMNS + 1;
      indices.push(a, b + 1, a + 1, a, b, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.userData.bodySurface = {angularSegments: COLUMNS, verticalSegments: 100};
  return geometry;
}

function checkSeam(upper, torso) {
  const seam = readTorsoSeam(torso);
  const p = upper.getAttribute('position'), n = upper.getAttribute('normal');
  for (let c = 0; c < COLUMNS; c++) {
    assert.ok(vector(p, c).distanceTo(new THREE.Vector3(...seam.points[c])) < 1e-6, 'seam gap ' + c);
    assert.ok(vector(n, c).distanceTo(new THREE.Vector3(...seam.normals[c])) < 1e-6, 'seam normal ' + c);
    // Second-order one-sided derivative: a plain secant would mix in curvature.
    const step = vector(p, COLUMNS + c).multiplyScalar(4)
      .sub(vector(p, c).multiplyScalar(3)).sub(vector(p, 2 * COLUMNS + c));
    const expected = new THREE.Vector3(seam.slopes[c][0], seam.slopes[c][1], 1);
    const degrees = THREE.MathUtils.radToDeg(step.angleTo(expected));
    assert.ok(degrees < 3, 'seam tangent ' + c + ' differs by ' + degrees.toFixed(2) + ' degrees');
  }
}

{
  const reference = createUpperBodyGeometry();
  const variant = createUpperBodyGeometry({bodyParameters: {neckWidth: 1.15, neckDepth: 0.85}});
  const measure = geometry => {
    const p = geometry.getAttribute('position');
    const ring = geometry.userData.bodySurface.neckRing;
    const xs = ring.map(index => p.getX(index));
    const ys = ring.map(index => p.getY(index));
    return {width: Math.max(...xs) - Math.min(...xs), depth: Math.max(...ys) - Math.min(...ys)};
  };
  const a = measure(reference), b = measure(variant);
  assert.ok(b.width / a.width > 1.145 && b.width / a.width < 1.155,
    'neck width parameter should scale the neck ring by 15%; got ' + (b.width / a.width));
  assert.ok(b.depth / a.depth > 0.845 && b.depth / a.depth < 0.855,
    'neck depth parameter should scale the neck ring by -15%; got ' + (b.depth / a.depth));
  checkTopology(variant, 'parameterized neck');
  reference.dispose();
  variant.dispose();
}

for (const f of [0.60, 0.643, 0.68]) {
  const torso = syntheticTorso(f);
  const upper = createUpperBodyGeometry({seam: readTorsoSeam(torso)});
  checkTopology(upper, 'seam at ' + f);
  checkSeam(upper, torso);
  upper.dispose();
}

{
  const torso = syntheticTorso(0.643);
  const bodyParameters = {
    torsoWidth: 1.14,
    torsoDepth: 1.08,
    waistWidth: 0.9,
    chestWidth: 1.16,
    chestDepth: 1.12,
    shoulderWidth: 1.12,
    armWidth: 1.1,
    armDepth: 0.92
  };
  const lowerMorph = applyBodyParameterMorph(torso, bodyParameters, 'lower-torso');
  assert.equal(lowerMorph.applied, true, 'lower torso morph should use the shared parameter object');
  const upper = createUpperBodyGeometry({
    seam: readTorsoSeam(torso),
    bodyParameters
  });
  checkTopology(upper, 'parameterized lower/upper body seam');
  checkSeam(upper, torso);
  upper.dispose();
}
assert.throws(() => createUpperBodyGeometry({seam: readTorsoSeam(syntheticTorso(0.8))}), /supported range/);

{
  const group = new THREE.Group();
  const cap = new THREE.Mesh(new THREE.BufferGeometry());
  cap.geometry.name = 'Parametric waist cap';
  const body = {geometry: syntheticTorso(0.643), meshes: [cap]};
  const upper = attachUpperBody({body, bodyGroup: group, material: new THREE.MeshBasicMaterial()});
  assert.equal(group.children.length, 5, 'upper body attaches its surface, neck cap, head and two SDF hand groups');
  assert.ok(upper.head && upper.head.parent === group, 'measured head loft is attached to the body group');
  assert.equal(upper.head.geometry.userData.bodySurface.kind, 'head-reference-loft',
    'attached head uses the reference-driven radial loft');
  assert.equal(upper.hands.length, 2);
  assert.deepEqual(upper.hands.map(hand => hand.side), ['right', 'left']);
  assert.ok(upper.hands.every(hand => hand.plates.length === 5
      && Number.isFinite(hand.digitFitRms) && hand.digitFitRms < 0.25),
    'both SDF hands register to the DDD finger landmarks');
  assert.ok(upper.hands.every(hand => Number.isFinite(hand.wristFitRms) && hand.wristFitRms < 0.04),
    'SDF wrist opening matches the capped forearm boundary');
  for (const hand of upper.hands) {
    const e = hand.group.matrix.elements;
    const axes = [
      new THREE.Vector3(e[0], e[1], e[2]),
      new THREE.Vector3(e[4], e[5], e[6]),
      new THREE.Vector3(e[8], e[9], e[10])
    ];
    assert.ok(axes.every(axis => axis.length() > 1e-5), hand.side + ': nonzero wrist-frame scale');
    assert.ok(Math.abs(axes[0].dot(axes[1])) < 1e-7
      && Math.abs(axes[0].dot(axes[2])) < 1e-7
      && Math.abs(axes[1].dot(axes[2])) < 1e-7,
    hand.side + ': wrist registration must not introduce shear');
    console.log('  ' + hand.side + ' SDF fit: wrist RMS=' + hand.wristFitRms.toFixed(4)
      + ', digit RMS=' + hand.digitFitRms.toFixed(4)
      + ', scale=' + Object.values(hand.group.userData.wristScale).map(value => value.toFixed(4)).join('/'));
  }
  assert.equal(body.meshes.length, 1, 'arms must not enter the garment-fit mesh list');
  assert.equal(cap.visible, false);
  upper.dispose();
  assert.equal(group.children.length, 0);
  assert.equal(cap.visible, true);
}

{
  const group = new THREE.Group();
  const cap = new THREE.Mesh(new THREE.BufferGeometry());
  cap.geometry.name = 'Parametric waist cap';
  const body = {geometry: syntheticTorso(0.643), meshes: [cap]};
  const material = new THREE.MeshBasicMaterial();
  const upper = attachUpperBody({
    body, bodyGroup: group, material,
    bodyParameters: {
      torsoWidth: 1.2, torsoDepth: 0.85, waistWidth: 0.8,
      chestWidth: 1.22, chestDepth: 1.2, shoulderWidth: 1.2,
      armWidth: 1.25, armDepth: 0.75
    }
  });
  checkTopology(upper.mesh.geometry, 'parameter extremes');
  checkSeam(upper.mesh.geometry, body.geometry);
  assert.ok(upper.hands.every(hand => Number.isFinite(hand.wristFitRms) && hand.wristFitRms < 0.04),
    'parameterized arm dimensions must preserve SDF hand registration');
  assert.ok(upper.hands.every(hand => Number.isFinite(hand.digitFitRms) && hand.digitFitRms < 0.25),
    'parameterized arm dimensions must preserve digit registration');
  upper.dispose();
  material.dispose();
  assert.equal(group.children.length, 0);
}

const dataPath = path.resolve(process.argv[2] ?? 'body-surface-data.json');
if (fs.existsSync(dataPath)) {
  const {createParametricBody} = await import('../src/fabric/parametric-body.js');
  const group = new THREE.Group(), material = new THREE.MeshStandardMaterial();
  const body = createParametricBody({THREE, bodyGroup: group, material,
    bodyData: JSON.parse(fs.readFileSync(dataPath, 'utf8'))});
  const upper = attachUpperBody({body, bodyGroup: group, material});
  checkTopology(upper.mesh.geometry, 'real torso');
  checkSeam(upper.mesh.geometry, body.geometry);
  upper.dispose();
  body.dispose();
  console.log('Upper body joined to the real torso.');
} else {
  console.log('SKIPPED real-torso integration: ' + dataPath + ' not found.');
}
console.log('Upper-body geometry tests passed.');
