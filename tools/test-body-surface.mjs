#!/usr/bin/env node
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {createParametricBody} from '../src/fabric/parametric-body.js';
import {createBodyOutline} from '../src/fabric/body-fit.js';
import {createSkirtSurface, createLegSurface} from '../src/fabric/geometry.js';

const bodyDataPath = path.resolve(process.argv[2] ?? 'body-surface-data.json');
assert.ok(fs.existsSync(bodyDataPath),
  'Missing ' + bodyDataPath + '. Place the local body data file in the repository root or pass its path as an argument.');
const bodyData = JSON.parse(fs.readFileSync(bodyDataPath, 'utf8'));
assert.equal(bodyData.schema, 'body-surface-data-v1');

const group = new THREE.Group();
const material = new THREE.MeshStandardMaterial({color: 0xe9b9ad, roughness: 0.58});
const body = createParametricBody({THREE, bodyGroup: group, material, bodyData});

function checkGeometry(mesh, label) {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  assert.ok(position && position.count > 0, label + ' has no positions');
  assert.ok(normal && normal.count === position.count, label + ' normal count mismatch');
  assert.ok([...position.array].every(Number.isFinite), label + ' contains non-finite positions');
  assert.ok([...normal.array].every(Number.isFinite), label + ' contains non-finite normals');
  const index = geometry.index;
  assert.ok(index && index.count > 0, label + ' has no indices');
  for (const value of index.array) assert.ok(value < position.count, label + ' index out of range');
  assert.ok(geometry.boundingBox && geometry.boundingSphere, label + ' is missing bounds');
  assert.ok(geometry.boundingBox.getSize(new THREE.Vector3()).toArray()
    .every(value => Number.isFinite(value) && value > 0), label + ' has degenerate bounds');
  return {
    vertices: position.count,
    triangles: index.count / 3,
    bounds: {
      min: geometry.boundingBox.min.toArray(),
      max: geometry.boundingBox.max.toArray()
    }
  };
}

assert.equal(body.legMeshes.length, 2);
assert.equal(body.footMeshes.length, 2);
assert.equal(body.meshes.length, 8, 'Expected legs, feet, torso, waist patch, inner bridge and waist cap.');

const torsoMetrics = checkGeometry(body.bodyMesh, 'Upper torso');
assert.equal(torsoMetrics.vertices, 169 * 101);
assert.equal(body.bodyMesh.geometry.userData.grid.step, 0.04);
assert.equal(body.bodyMesh.geometry.userData.bodySurface.kind, 'upper-torso');

const legMetrics = body.legMeshes.map((mesh, index) => {
  const metrics = checkGeometry(mesh, 'Leg ' + index);
  assert.equal(metrics.vertices, 129 * 185);
  assert.equal(mesh.geometry.userData.bodySurface.verticalRows, 184);
  assert.equal(mesh.geometry.userData.bodySurface.sourceDrawStartRow, 27);
  assert.equal(mesh.geometry.userData.bodySurface.sourceSideWedgeStartRow > 27, true);
  return metrics;
});

const footMetrics = body.footMeshes.map((mesh, index) => {
  const metrics = checkGeometry(mesh, 'Foot ' + index);
  assert.equal(metrics.vertices, 13778);
  assert.equal(metrics.triangles, 26856);
  assert.equal(mesh.geometry.getAttribute('nailChart').itemSize, 4);
  assert.equal(mesh.geometry.getAttribute('jointChart').itemSize, 2);
  assert.equal(mesh.geometry.getAttribute('nativeFoot').itemSize, 3);
  assert.equal(mesh.geometry.getAttribute('reliefChart').itemSize, 4);
  assert.equal(mesh.geometry.userData.foot.sourceVertexStride, 25);
  return metrics;
});

const waistMetrics = checkGeometry(
  {geometry: body.meshes.find(mesh => mesh.name === 'Parametric waist seam patch').geometry},
  'Waist seam patch'
);

// --- Regressions -----------------------------------------------------------
const EXPECTED_SOURCE_DIGESTS = ['8b9c01667f3612ca','f7e82a4122b2abb3','bf659db61907bf4c','0c3ba2825ead4bd4','5d838daf59a4e7ba','7c874e070cccf8f8','34c914c1e4962cf4'];
// Ankles and feet once flared into wide cones, and the thighs had notches.
for (const mesh of body.legMeshes) {
  const side = mesh.geometry.userData.bodySurface.side;
  const p = mesh.geometry.getAttribute('position');
  const used = new Set(mesh.geometry.index.array.slice(mesh.geometry.drawRange.start));
  let footReach = 0;
  let innerOverlap = 0;
  for (const i of used) {
    if (p.getZ(i) < -3.6) footReach = Math.max(footReach, Math.abs(p.getX(i) - side * 0.45));
    if (p.getZ(i) < -1.5) innerOverlap = Math.max(innerOverlap, -side * p.getX(i));
  }
  assert.ok(footReach < 0.3, 'Foot/ankle shell is too wide: ' + footReach);
  assert.ok(innerOverlap <= 0, 'Leg crosses the body centre line: ' + innerOverlap);

  // The periodic seam must stay smooth after the conversion to Z-up.
  const n = mesh.geometry.getAttribute('normal');
  for (let row = 0; row <= 184; row++) {
    const first = row * 129;
    for (const get of ['getX', 'getY', 'getZ']) {
      assert.ok(Math.abs(n[get](first) - n[get](first + 128)) < 1e-6, 'Open normal seam at row ' + row);
    }
  }
}

// Digests of geometry that was compared against the provided source builders.
// Only hashes are stored, so no bodyData data enters the repository.
{
  const digest = mesh => createHash('sha256').update(Buffer.from(Int32Array.from(
    mesh.geometry.getAttribute('position').array, v => Math.round(v * 1e4)).buffer)).digest('hex').slice(0, 16);
  assert.deepEqual(
    body.meshes.filter(mesh => mesh !== body.bridgeMesh).map(digest),
    EXPECTED_SOURCE_DIGESTS
  );
}

// The strip between the legs must meet both open leg edges along its full length.
const bridgeMetrics = checkGeometry(body.bridgeMesh, 'Inner-thigh bridge');
assert.equal(body.bridgeMesh.geometry.userData.anatomicalRefinement.transverseSegments, 256);
assert.equal(bridgeMetrics.vertices, 13107);
const bridgeRefinement = body.bridgeMesh.geometry.userData.anatomicalRefinement;
assert.equal(bridgeMetrics.triangles + bridgeRefinement.removedDegenerateTriangles,
  (bridgeRefinement.transverseSegments) * (bridgeRefinement.longitudinalSections - 1) * 2,
  'Bridge triangle accounting differs from the generated grid');
assert.ok(bridgeRefinement.collapsedRows.length > 0,
  'Expected at least one naturally collapsed bridge cross-section');
assert.equal(bridgeRefinement.removedOutsideCollapsedRows, 0,
  'Degenerate faces were removed away from collapsed cross-sections');
assert.equal(bridgeRefinement.minimumTriangleAreaMetersSquared, 1e-10);

const bridgePosition = body.bridgeMesh.geometry.getAttribute('position');
const bridgeNormal = body.bridgeMesh.geometry.getAttribute('normal');
const bridgeColumns = 257; // 256 divisions resolve the local fold/recess profiles without coarse facets.
assert.equal(bridgePosition.count % bridgeColumns, 0, 'Inner bridge has an incomplete row');
const bridgeRows = bridgePosition.count / bridgeColumns;
const collapsedRows = new Set(bridgeRefinement.collapsedRows);
const nearestLegVertex = bridgeIndex => {
  let nearestLeg = -1;
  let nearestVertex = -1;
  let bestDistanceSq = Infinity;
  for (let legIndex = 0; legIndex < body.legMeshes.length; legIndex++) {
    const position = body.legMeshes[legIndex].geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      const dx = position.getX(i) - bridgePosition.getX(bridgeIndex);
      const dy = position.getY(i) - bridgePosition.getY(bridgeIndex);
      const dz = position.getZ(i) - bridgePosition.getZ(bridgeIndex);
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        nearestLeg = legIndex;
        nearestVertex = i;
      }
    }
  }
  return {legIndex: nearestLeg, index: nearestVertex, distance: Math.sqrt(bestDistanceSq)};
};
for (let row = 0; row < bridgeRows; row++) {
  const leftIndex = row * bridgeColumns;
  const rightIndex = leftIndex + bridgeColumns - 1;
  const left = nearestLegVertex(leftIndex);
  const right = nearestLegVertex(rightIndex);
  assert.ok(left.distance < 1e-4,
    'Inner bridge left edge is detached at row ' + row + ': ' + left.distance);
  assert.ok(right.distance < 1e-4,
    'Inner bridge right edge is detached at row ' + row + ': ' + right.distance);

  if (collapsedRows.has(row)) {
    const nx = bridgeNormal.getX(leftIndex);
    const ny = bridgeNormal.getY(leftIndex);
    const nz = bridgeNormal.getZ(leftIndex);
    for (let column = 1; column < bridgeColumns; column++) {
      const index = row * bridgeColumns + column;
      assert.ok(Math.abs(bridgeNormal.getX(index) - nx) < 1e-6
        && Math.abs(bridgeNormal.getY(index) - ny) < 1e-6
        && Math.abs(bridgeNormal.getZ(index) - nz) < 1e-6,
      'Collapsed bridge pole has inconsistent duplicate normals at row ' + row);
    }
  } else {
    for (const [bridgeIndex, nearest] of [[leftIndex, left], [rightIndex, right]]) {
      const legNormal = body.legMeshes[nearest.legIndex].geometry.getAttribute('normal');
      for (const axis of ['getX', 'getY', 'getZ']) {
        assert.ok(Math.abs(bridgeNormal[axis](bridgeIndex) - legNormal[axis](nearest.index)) < 1e-6,
          'Bridge/leg shading seam at row ' + row + ', column ' + (bridgeIndex % bridgeColumns));
      }
    }
  }

}

// Seam metrics use original leg normals provided before the boundary-normal
// stitch, so matching normals alone cannot make the tangent test pass.
const seamInfo = bridgeRefinement.seamContinuity;
assert.ok(seamInfo && seamInfo.blendColumns > 0, 'Missing bridge curvature-continuity metadata');
assert.equal(seamInfo.edgeSamples.length, 2);
const seamByLeg = body.legMeshes.map(() => ({
  samples: 0,
  maximumPositionGapMeters: 0,
  maximumTangentPlaneDeviationDegrees: 0,
  maximumCurvatureDeviationPerMeter: 0,
  maximumCurvatureFitRmsMeters: 0
}));
let measuredMaximumCurvatureDeviation = 0;
for (let edge = 0; edge < 2; edge++) {
  assert.ok(seamInfo.edgeSamples[edge].length > 0, 'Missing seam samples for bridge edge ' + edge);
  for (const sample of seamInfo.edgeSamples[edge]) {
    assert.ok(!collapsedRows.has(sample.row), 'Collapsed pole row was included in seam fitting');
    const bridgeIndex = sample.row * bridgeColumns + (edge === 0 ? 0 : bridgeColumns - 1);
    const hit = nearestLegVertex(bridgeIndex);
    assert.equal(hit.legIndex, sample.legIndex, 'Seam sample mapped to a different leg than the test');
    const legPosition = body.legMeshes[hit.legIndex].geometry.getAttribute('position');
    const gap = Math.hypot(
      bridgePosition.getX(bridgeIndex) - legPosition.getX(hit.index),
      bridgePosition.getY(bridgeIndex) - legPosition.getY(hit.index),
      bridgePosition.getZ(bridgeIndex) - legPosition.getZ(hit.index));
    assert.ok(gap < 1e-4, 'Bridge seam positional gap exceeds tolerance: ' + gap);

    const origin = [bridgePosition.getX(bridgeIndex), bridgePosition.getY(bridgeIndex), bridgePosition.getZ(bridgeIndex)];
    const firstIndex = bridgeIndex + (edge === 0 ? 1 : -1);
    const first = [bridgePosition.getX(firstIndex), bridgePosition.getY(firstIndex), bridgePosition.getZ(firstIndex)];
    const firstDelta = first.map((value, axis) => value - origin[axis]);
    const firstLength = Math.hypot(...firstDelta) || 1;
    const normalDot = firstDelta[0] * sample.legNormal[0]
      + firstDelta[1] * sample.legNormal[1] + firstDelta[2] * sample.legNormal[2];
    const tangentAngle = Math.asin(Math.min(1, Math.abs(normalDot) / firstLength)) * 180 / Math.PI;

    const acrossSamples = [];
    let acrossScale = 0;
    for (let column = 1; column <= Math.min(12, seamInfo.blendColumns); column++) {
      const index = bridgeIndex + (edge === 0 ? column : -column);
      const dx = bridgePosition.getX(index) - origin[0];
      const dy = bridgePosition.getY(index) - origin[1];
      const dz = bridgePosition.getZ(index) - origin[2];
      const across = dx * sample.tangentAcross[0]
        + dy * sample.tangentAcross[1] + dz * sample.tangentAcross[2];
      const height = dx * sample.legNormal[0]
        + dy * sample.legNormal[1] + dz * sample.legNormal[2];
      acrossScale = Math.max(acrossScale, Math.abs(across));
      acrossSamples.push({across, height});
    }
    let bridgeAcrossCurvature = NaN;
    if (acrossSamples.length >= 3 && acrossScale > 1e-7) {
      let aa = 0, ab = 0, bb = 0, ay = 0, by = 0;
      for (const point of acrossSamples) {
        const x = point.across / acrossScale;
        const f1 = x, f2 = 0.5 * x * x, value = point.height / acrossScale;
        aa += f1 * f1; ab += f1 * f2; bb += f2 * f2;
        ay += f1 * value; by += f2 * value;
      }
      const determinant = aa * bb - ab * ab;
      if (Math.abs(determinant) > 1e-12) {
        bridgeAcrossCurvature = (by * aa - ay * ab) / determinant / acrossScale;
      }
    }
    const curvatureDeviation = Math.abs(bridgeAcrossCurvature - sample.curvature[2]);

    const legMetrics = seamByLeg[hit.legIndex];
    legMetrics.samples++;
    legMetrics.maximumPositionGapMeters = Math.max(legMetrics.maximumPositionGapMeters, gap);
    legMetrics.maximumTangentPlaneDeviationDegrees = Math.max(
      legMetrics.maximumTangentPlaneDeviationDegrees, tangentAngle);
    if (Number.isFinite(curvatureDeviation)) {
      legMetrics.maximumCurvatureDeviationPerMeter = Math.max(
        legMetrics.maximumCurvatureDeviationPerMeter, curvatureDeviation);
    }
    legMetrics.maximumCurvatureFitRmsMeters = Math.max(
      legMetrics.maximumCurvatureFitRmsMeters, sample.curvatureFitRmsMeters);
    if (Number.isFinite(curvatureDeviation)) {
      measuredMaximumCurvatureDeviation = Math.max(measuredMaximumCurvatureDeviation, curvatureDeviation);
    }
  }
}
for (let legIndex = 0; legIndex < seamByLeg.length; legIndex++) {
  const metrics = seamByLeg[legIndex];
  assert.ok(metrics.samples > 0, 'No seam samples were measured for leg ' + legIndex);
  assert.ok(metrics.maximumTangentPlaneDeviationDegrees < 4,
    'Leg ' + legIndex + ' bridge departure angle is ' + metrics.maximumTangentPlaneDeviationDegrees + ' degrees');
  assert.ok(Number.isFinite(metrics.maximumCurvatureDeviationPerMeter),
    'Leg ' + legIndex + ' curvature-step metric is not finite');
}
assert.ok(Number.isFinite(measuredMaximumCurvatureDeviation));
console.log('Bridge seam by leg: ' + JSON.stringify(seamByLeg)
  + '; curvature-fit fallbacks=' + seamInfo.curvatureFitFallbackRows);

// The welded strip must be a two-manifold: only the intended outer perimeter
// may have single-use edges, and no edge may be shared by more than two faces.
const bridgeIndex = body.bridgeMesh.geometry.index.array;
const edgeUse = new Map();
for (let i = 0; i < bridgeIndex.length; i += 3) {
  for (const [a, b] of [
    [bridgeIndex[i], bridgeIndex[i + 1]],
    [bridgeIndex[i + 1], bridgeIndex[i + 2]],
    [bridgeIndex[i + 2], bridgeIndex[i]]
  ]) {
    const key = a < b ? a + ':' + b : b + ':' + a;
    edgeUse.set(key, (edgeUse.get(key) || 0) + 1);
  }
}
let boundaryEdgeCount = 0;
let minimumTriangleArea = Infinity;
const p0 = new THREE.Vector3();
const p1 = new THREE.Vector3();
const p2 = new THREE.Vector3();
const edgeA = new THREE.Vector3();
const edgeB = new THREE.Vector3();
const cross = new THREE.Vector3();
for (let i = 0; i < bridgeIndex.length; i += 3) {
  p0.fromBufferAttribute(bridgePosition, bridgeIndex[i]);
  p1.fromBufferAttribute(bridgePosition, bridgeIndex[i + 1]);
  p2.fromBufferAttribute(bridgePosition, bridgeIndex[i + 2]);
  edgeA.subVectors(p1, p0);
  edgeB.subVectors(p2, p0);
  minimumTriangleArea = Math.min(minimumTriangleArea,
    cross.crossVectors(edgeA, edgeB).length() * 0.5);
}
for (const [key, uses] of edgeUse) {
  assert.ok(uses <= 2, 'Non-manifold inner bridge edge ' + key + ' has ' + uses + ' faces');
  if (uses === 1) {
    boundaryEdgeCount++;
    const [a, b] = key.split(':').map(Number);
    const rowA = Math.floor(a / bridgeColumns);
    const rowB = Math.floor(b / bridgeColumns);
    const colA = a % bridgeColumns;
    const colB = b % bridgeColumns;
    const rowAIsPole = collapsedRows.has(rowA);
    const rowBIsPole = collapsedRows.has(rowB);
    const onLeftSide = (rowAIsPole || colA === 0) && (rowBIsPole || colB === 0);
    const onRightSide = (rowAIsPole || colA === bridgeColumns - 1)
      && (rowBIsPole || colB === bridgeColumns - 1);
    const onSide = onLeftSide || onRightSide;
    const onEnd = (rowA === 0 && rowB === 0)
      || (rowA === bridgeRows - 1 && rowB === bridgeRows - 1);
    assert.ok(onSide || onEnd, 'Unexpected interior boundary edge ' + key);
  }
}
assert.ok(boundaryEdgeCount > 0, 'Bridge is missing its expected open perimeter');

assert.ok(minimumTriangleArea > bridgeRefinement.minimumTriangleAreaMetersSquared,
  'Welded inner bridge still contains a collapsed triangle: ' + minimumTriangleArea);

let maximumNormalLengthError = 0;
for (let i = 0; i < bridgeNormal.count; i++) {
  const length = Math.hypot(bridgeNormal.getX(i), bridgeNormal.getY(i), bridgeNormal.getZ(i));
  maximumNormalLengthError = Math.max(maximumNormalLengthError, Math.abs(length - 1));
}
assert.ok(maximumNormalLengthError < 1e-4,
  'Inner bridge contains non-unit normals: ' + maximumNormalLengthError);

assert.equal(bridgeRefinement.profile, 'pelvic-surface-landmarks-v6');
assert.equal(bridgeRefinement.landmarkProfile.outerFoldCenterU, 0.43);
assert.equal(bridgeRefinement.landmarkProfile.innerFoldAmplitude, 0.0014);
assert.equal(bridgeRefinement.landmarkProfile.midlineGrooveCenterHeight, 3.33);
assert.equal(bridgeRefinement.landmarkProfile.pelvicBridgeRapheCenterHeight, 3.235);
assert.ok(bridgeRefinement.amplitudeMeters.adductorPeak > 0);
assert.ok(bridgeRefinement.amplitudeMeters.gracilisSweepPeak > 0);
assert.ok(bridgeRefinement.amplitudeMeters.pubicConvergencePeak > 0);
assert.ok(bridgeRefinement.centralAmplitudeMeters.pelvicBridgeBodySupport > 0);
assert.ok(bridgeRefinement.centralAmplitudeMeters.posteriorpelvicBridgeBlend > 0);
assert.ok(bridgeRefinement.centralAmplitudeMeters.centralMidlineTransition > 0);
assert.equal(bridgeRefinement.centralAmplitudeMeters.featureGain, 1.5);
assert.ok(bridgeRefinement.externalLandmarkAmplitudeMeters.pelvicFoldouterFold > 0);
assert.ok(bridgeRefinement.externalLandmarkAmplitudeMeters.pelvicFoldinnerFold > 0);
assert.ok(bridgeRefinement.externalLandmarkAmplitudeMeters.upperMidlineHood > 0);
assert.ok(bridgeRefinement.externalLandmarkAmplitudeMeters.centralRecess > 0);
assert.ok(bridgeRefinement.externalLandmarkAmplitudeMeters.posteriorSphincterRim > 0);
assert.ok(bridgeRefinement.externalLandmarkAmplitudeMeters.posteriorCenterRecess > 0);
assert.equal(bridgeRefinement.externalLandmarkAmplitudeMeters.featureGain, 2.6);
assert.match(bridgeRefinement.centralRegion, /without through-holes/);
assert.ok(bridgeRefinement.maximumDisplacementMeters > 0,
  'Anatomical contour did not change any bridge vertex');
assert.ok(bridgeRefinement.maximumDisplacementMeters <= 0.020,
  'Measured bridge contour exceeds its 20 mm displacement budget: '
    + bridgeRefinement.maximumDisplacementMeters);
assert.ok(bridgeRefinement.maximumCentralFeatureDisplacementMeters >= 0.005,
  'Central pelvicBridge landmarks are too weak to be visibly distinguishable: '
    + bridgeRefinement.maximumCentralFeatureDisplacementMeters);
assert.ok(bridgeRefinement.maximumCentralFeatureDisplacementMeters <= 0.015,
  'Central pelvicBridge landmarks exceed their 15 mm local displacement budget: '
    + bridgeRefinement.maximumCentralFeatureDisplacementMeters);
assert.ok(bridgeRefinement.maximumExternalLandmarkDisplacementMeters >= 0.005,
  'External pelvicBridge landmarks are too weak to be distinguishable: '
    + bridgeRefinement.maximumExternalLandmarkDisplacementMeters);
assert.ok(bridgeRefinement.maximumExternalLandmarkDisplacementMeters <= 0.012,
  'External pelvicBridge landmarks exceed their 12 mm local displacement budget: '
    + bridgeRefinement.maximumExternalLandmarkDisplacementMeters);

const anatomicalOffset = body.bridgeMesh.geometry.getAttribute('anatomicalOffset');
const centralFeatureOffset = body.bridgeMesh.geometry.getAttribute('centralFeatureOffset');
const externalLandmarkOffset = body.bridgeMesh.geometry.getAttribute('externalLandmarkOffset');
assert.ok(externalLandmarkOffset && externalLandmarkOffset.count === bridgePosition.count,
  'External pelvicBridge landmark diagnostic is missing or has an incorrect vertex count');
assert.ok([...externalLandmarkOffset.array].every(Number.isFinite),
  'External pelvicBridge landmark diagnostic contains non-finite values');
let measuredExternalLandmarkDisplacement = 0;
for (const value of externalLandmarkOffset.array) {
  measuredExternalLandmarkDisplacement = Math.max(measuredExternalLandmarkDisplacement, Math.abs(value));
}
assert.ok(Math.abs(measuredExternalLandmarkDisplacement
  - bridgeRefinement.maximumExternalLandmarkDisplacementMeters) < 1e-6,
'Reported external landmark displacement does not match its vertex attribute');

assert.ok(centralFeatureOffset && centralFeatureOffset.count === bridgePosition.count,
  'Central pelvicBridge feature diagnostic is missing or has an incorrect vertex count');
assert.ok([...centralFeatureOffset.array].every(Number.isFinite),
  'Central pelvicBridge feature diagnostic contains non-finite values');
let measuredCentralFeatureDisplacement = 0;
for (const value of centralFeatureOffset.array) {
  measuredCentralFeatureDisplacement = Math.max(measuredCentralFeatureDisplacement, Math.abs(value));
}
assert.ok(Math.abs(measuredCentralFeatureDisplacement
  - bridgeRefinement.maximumCentralFeatureDisplacementMeters) < 1e-6,
'Reported central pelvicBridge displacement does not match its vertex attribute');

assert.ok(anatomicalOffset && anatomicalOffset.count === bridgePosition.count,
  'Bridge anatomical offset diagnostic is missing or has an incorrect vertex count');
assert.ok([...anatomicalOffset.array].every(Number.isFinite),
  'Bridge anatomical offset contains non-finite values');
let maximumTransverseOffsetStep = 0;
let maximumLongitudinalOffsetStep = 0;
for (let row = 0; row < bridgeRows; row++) {
  assert.ok(Math.abs(anatomicalOffset.getX(row * bridgeColumns)) < 1e-8
    && Math.abs(anatomicalOffset.getX(row * bridgeColumns + bridgeColumns - 1)) < 1e-8,
  'Anatomical contour moved a bridge/leg attachment edge at row ' + row);
  assert.ok(Math.abs(centralFeatureOffset.getX(row * bridgeColumns)) < 1e-8
    && Math.abs(centralFeatureOffset.getX(row * bridgeColumns + bridgeColumns - 1)) < 1e-8,
  'Central pelvicBridge feature moved a bridge/leg attachment edge at row ' + row);
  assert.ok(Math.abs(externalLandmarkOffset.getX(row * bridgeColumns)) < 1e-8
    && Math.abs(externalLandmarkOffset.getX(row * bridgeColumns + bridgeColumns - 1)) < 1e-8,
  'External pelvicBridge landmark moved a bridge/leg attachment edge at row ' + row);
  for (let column = 1; column < bridgeColumns; column++) {
    maximumTransverseOffsetStep = Math.max(maximumTransverseOffsetStep,
      Math.abs(anatomicalOffset.getX(row * bridgeColumns + column)
        - anatomicalOffset.getX(row * bridgeColumns + column - 1)));
  }
}
const longitudinalStepDetail = {
  rowFrom: -1, rowTo: -1, heightFromMeters: null, heightToMeters: null,
  column: -1, u: null, totalMeters: 0,
  baseAdductorMeters: 0, centralpelvicBridgeMeters: 0, externalLandmarkMeters: 0
};
const maximumLongitudinalByComponent = {
  totalMeters: 0, baseAdductorMeters: 0, centralpelvicBridgeMeters: 0, externalLandmarkMeters: 0
};
for (let row = 1; row < bridgeRows; row++) {
  for (let column = 0; column < bridgeColumns; column++) {
    const currentIndex = row * bridgeColumns + column;
    const previousIndex = (row - 1) * bridgeColumns + column;
    const totalDelta = anatomicalOffset.getX(currentIndex) - anatomicalOffset.getX(previousIndex);
    const centralDelta = centralFeatureOffset.getX(currentIndex) - centralFeatureOffset.getX(previousIndex);
    const externalDelta = externalLandmarkOffset.getX(currentIndex) - externalLandmarkOffset.getX(previousIndex);
    const baseDelta = totalDelta - centralDelta;
    const centralpelvicBridgeDelta = centralDelta - externalDelta;
    const components = {
      totalMeters: Math.abs(totalDelta),
      baseAdductorMeters: Math.abs(baseDelta),
      centralpelvicBridgeMeters: Math.abs(centralpelvicBridgeDelta),
      externalLandmarkMeters: Math.abs(externalDelta)
    };
    for (const [key, value] of Object.entries(components)) {
      maximumLongitudinalByComponent[key] = Math.max(maximumLongitudinalByComponent[key], value);
    }
    if (components.totalMeters > maximumLongitudinalOffsetStep) {
      maximumLongitudinalOffsetStep = components.totalMeters;
      longitudinalStepDetail.rowFrom = row - 1;
      longitudinalStepDetail.rowTo = row;
      longitudinalStepDetail.heightFromMeters = bridgeRefinement.sectionHeightsMeters?.[row - 1] ?? null;
      longitudinalStepDetail.heightToMeters = bridgeRefinement.sectionHeightsMeters?.[row] ?? null;
      longitudinalStepDetail.column = column;
      longitudinalStepDetail.u = column / (bridgeColumns - 1);
      longitudinalStepDetail.totalMeters = components.totalMeters;
      longitudinalStepDetail.baseAdductorMeters = baseDelta;
      longitudinalStepDetail.centralpelvicBridgeMeters = centralpelvicBridgeDelta;
      longitudinalStepDetail.externalLandmarkMeters = externalDelta;
    }
  }
}
console.log('Bridge longitudinal contour step diagnostic: '
  + JSON.stringify({maximum: longitudinalStepDetail, byComponent: maximumLongitudinalByComponent}));
assert.ok(maximumTransverseOffsetStep < 0.001,
  'Anatomical contour has an abrupt transverse step: ' + maximumTransverseOffsetStep);
assert.ok(maximumLongitudinalOffsetStep < 0.001,
  'Anatomical contour has an abrupt longitudinal step: '
    + maximumLongitudinalOffsetStep + ' m at row ' + longitudinalStepDetail.rowFrom
    + '->' + longitudinalStepDetail.rowTo + ', column ' + longitudinalStepDetail.column
    + ' (u=' + longitudinalStepDetail.u + ')');


// --- Garment fit -----------------------------------------------------------
const outline = createBodyOutline(body.meshes.map(mesh => mesh.geometry));
for (const hemRadius of [0.91, 1.02]) {
  const skirt = createSkirtSurface({outline, hemRadius});
  const p = skirt.geometry.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const gap = Math.hypot(p.getX(i), p.getY(i)) - outline.radiusAt(p.getX(i), p.getY(i), p.getZ(i));
    assert.ok(gap > 0.012, 'Skirt rest shape cuts into the body: ' + gap);
  }
}

const hosiery = body.legMeshes.map((mesh, i) => createLegSurface({
  side: i ? 1 : -1,
  bodyGroup: group,
  hip: body.jointRegistry.get((i ? 'Right' : 'Left') + ' hip').pivot,
  knee: body.jointRegistry.get((i ? 'Right' : 'Left') + ' knee').pivot,
  ankle: body.jointRegistry.get((i ? 'Right' : 'Left') + ' ankle').pivot,
  fit: mesh.geometry
}));
hosiery.forEach((surface, i) => {
  const skin = body.legMeshes[i].geometry.getAttribute('position').array;
  for (const index of new Set(surface.geometry.index.array)) {
    const o = index * 3;
    const gap = Math.hypot(surface.clothRest[o] - skin[o], surface.clothRest[o + 1] - skin[o + 1],
      surface.clothRest[o + 2] - skin[o + 2]);
    assert.ok(Math.abs(gap - 0.006) < 1e-4, 'Tights do not follow the provided leg: ' + gap);
  }
});

console.log(JSON.stringify({
  status: 'valid',
  bodyDataSchema: bodyData.schema,
  torso: torsoMetrics,
  legs: legMetrics,
  feet: footMetrics,
  innerBridge: bridgeMetrics,
  bridgeSurface: {
    minimumTriangleArea,
    maximumNormalLengthError,
    maximumAddedContourDisplacement: bridgeRefinement.maximumDisplacementMeters,
    maximumCentralFeatureDisplacement: bridgeRefinement.maximumCentralFeatureDisplacementMeters,
    maximumExternalLandmarkDisplacement: bridgeRefinement.maximumExternalLandmarkDisplacementMeters,
    maximumTransverseOffsetStep,
    maximumLongitudinalOffsetStep,
    longitudinalStepDetail,
    maximumLongitudinalByComponent,
    seamByLeg,
    maximumCurvatureDeviationPerMeter: measuredMaximumCurvatureDeviation,
    seamCorrectionMeters: {
      maximum: seamInfo.maximumCorrectionMeters,
      curvatureFitRms: seamInfo.maximumCurvatureFitRmsMeters
    },
    removedDegenerateTriangles: bridgeRefinement.removedDegenerateTriangles,
    collapsedRows: bridgeRefinement.collapsedRows,
    removedOutsideCollapsedRows: bridgeRefinement.removedOutsideCollapsedRows,
    boundaryEdges: boundaryEdgeCount
  },
  waist: waistMetrics
}, null, 2));

body.dispose();
material.dispose();
