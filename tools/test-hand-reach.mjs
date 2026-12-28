#!/usr/bin/env node
/**
 * Deterministic, data-free reach regression for both SDF hands.
 *
 * Uses the same upper-body generator, shoulder joints and five-digit hand rig
 * as the app. The torso fixture is deliberately synthetic, so this test runs
 * in CI without the private body-surface-data.json asset.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as THREE from 'three';
import {attachUpperBody} from '../src/fabric/upper-body/upper-body.js';
import {createParametricBody} from '../src/fabric/parametric-body.js';
import {createHandRig} from '../src/fabric/hand-rig.js';
import {createJoints} from '../src/fabric/joints.js';

const H = 7.68;
const FLOOR_Z = -4.54;
const bodyGroup = new THREE.Group();
const material = new THREE.MeshBasicMaterial();
const positions = [];
const indices = [];
const columns = 168, rows = 100;
const topZ = FLOOR_Z + 0.643 * H;

for (let row = 0; row <= rows; row++) {
  for (let column = 0; column <= columns; column++) {
    const angle = column / columns * Math.PI * 2;
    positions.push(
      Math.cos(angle) * 0.62,
      Math.sin(angle) * 0.42,
      topZ - (rows - row) * 0.01
    );
    if (row < rows && column < columns) {
      const i = row * (columns + 1) + column;
      indices.push(i, i + 1, i + columns + 2, i, i + columns + 2, i + columns + 1);
    }
  }
}

const torsoGeometry = new THREE.BufferGeometry();
torsoGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
torsoGeometry.setIndex(indices);
torsoGeometry.computeVertexNormals();
torsoGeometry.userData.bodySurface = {angularSegments: columns, verticalSegments: rows};
const torsoMesh = new THREE.Mesh(torsoGeometry, material);
torsoMesh.name = 'Reach test torso';
bodyGroup.add(torsoMesh);

const body = {geometry: torsoGeometry, meshes: [torsoMesh]};
const upper = attachUpperBody({THREE, body, bodyGroup, material});
const handRig = createHandRig({geometry: upper.mesh.geometry, hands: upper.hands});
const joints = createJoints({
  THREE,
  bodyGroup,
  meshes: [...body.meshes, ...upper.meshes],
  hands: upper.hands,
  handRig
});

const bodyInfo = upper.mesh.geometry.userData.bodySurface;
assert.ok(bodyInfo?.armStart > 0, 'upper-body mesh exposes its torso/arm boundary');

function collectSurfaceVertices(mesh, minHeight, maxHeight, maxLateral) {
  const position = mesh.geometry.getAttribute('position');
  const normal = mesh.geometry.getAttribute('normal');
  const ids = [];
  for (let i = 0; i < position.count; i++) {
    const height = (position.getZ(i) - FLOOR_Z) / H;
    if (height < minHeight || height > maxHeight) continue;
    if (Math.abs(position.getX(i)) > maxLateral * H) continue;
    // +Y is anterior in the studio coordinate system.
    if (normal.getY(i) < 0.48) continue;
    ids.push(i);
  }
  return ids;
}

const bellyVertices = collectSurfaceVertices(torsoMesh, 0.535, 0.643, 0.14);
const chestVertices = collectSurfaceVertices(upper.mesh, 0.675, 0.765, 0.14);
assert.ok(bellyVertices.length > 40,
  'synthetic torso fixture exposes a usable anterior belly target: ' + bellyVertices.length);
assert.ok(chestVertices.length > 40,
  'upper-body fixture exposes a usable anterior chest target: ' + chestVertices.length);

const tipNames = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
function fingertips(skeleton, side) {
  return tipNames.map(name => skeleton[side + name + 'Tip']).filter(Boolean);
}
function minimumDistance(points, mesh, ids) {
  const position = mesh.geometry.getAttribute('position');
  const normals = mesh.geometry.getAttribute('normal');
  let bestSquared = Infinity, bestTip = null, bestTarget = null, bestNormal = null;
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  for (let tipIndex = 0; tipIndex < points.length; tipIndex++) {
    const tip = points[tipIndex];
    for (const i of ids) {
      point.fromBufferAttribute(position, i);
      const distanceSquared = tip.distanceToSquared(point);
      if (distanceSquared < bestSquared) {
        bestSquared = distanceSquared;
        bestTip = tip.toArray();
        bestTarget = point.toArray();
        bestNormal.fromBufferAttribute(normals, i);
      }
    }
  }
  // Positive is outside the target surface; negative is an estimated local
  // penetration depth along the nearest vertex normal (not a full mesh test).
  const signedOffset = new THREE.Vector3(...bestTip)
    .sub(new THREE.Vector3(...bestTarget)).dot(bestNormal);
  return {
    distance: Math.sqrt(bestSquared),
    tip: bestTip,
    target: bestTarget,
    normal: bestNormal.toArray(),
    signedOffset,
    penetrationEstimate: Math.max(0, -signedOffset)
  };
}

// Cover both ends and interior points of every advertised control range.
const elevations = [0, 30, 60, 90];
const swings = [-40, 0, 40, 90];
const reaches = [-65, -20, 25, 70, 105];
const rotations = [-55, 0, 40, 79];
const elbows = [0, 45, 90, 130];
const report = {
  coordinateConvention: 'Z up, +Y anterior, positive reach moves toward the midline',
  threshold: 0.18,
  pass: false,
  targets: {bellyVertices: bellyVertices.length, chestVertices: chestVertices.length},
  restHands: (() => {
    const rest = joints.posedSkeleton();
    return Object.fromEntries(['left', 'right'].map(side => [side, {
      shoulder: rest[side + 'Shoulder']?.toArray(),
      wrist: rest[side + 'Wrist']?.toArray(),
      indexTip: rest[side + 'IndexTip']?.toArray()
    }]));
  })(),
  sides: {}
};
console.log('Neutral hand registration: ' + JSON.stringify(report.restHands));
let clock = 0;

for (const side of ['left', 'right']) {
  const best = {
    belly: {distance: Infinity, pose: null},
    chest: {distance: Infinity, pose: null}
  };

  for (const elevation of elevations) {
    for (const swing of swings) {
      for (const reach of reaches) {
        for (const rotation of rotations) {
          for (const elbow of elbows) {
            const pose = {
              [side + 'Shoulder']: elevation,
              [side + 'ShoulderSwing']: swing,
              [side + 'ShoulderReach']: reach,
              [side + 'ShoulderRotation']: rotation,
              [side + 'Elbow']: elbow
            };
            joints.setPose(pose);
            joints.update(clock += 1 / 60);
            const skeleton = joints.posedSkeleton();
            const tips = fingertips(skeleton, side);
            assert.equal(tips.length, 5, side + ' hand exposes all five fingertips');
            const hand = upper.hands.find(item => item.side === side);
            const handWrist = new THREE.Vector3(0, 0.42, 0).applyMatrix4(hand.group.matrix);
            const wristAlignment = skeleton[side + 'Wrist'].distanceTo(handWrist);

            const belly = minimumDistance(tips, torsoMesh, bellyVertices);
            const chest = minimumDistance(tips, upper.mesh, chestVertices);
            if (belly.distance < best.belly.distance) best.belly = {
              ...belly, pose, wrist: skeleton[side + 'Wrist'].toArray(),
              handWrist: handWrist.toArray(), wristAlignment
            };
            if (chest.distance < best.chest.distance) best.chest = {
              ...chest, pose, wrist: skeleton[side + 'Wrist'].toArray(),
              handWrist: handWrist.toArray(), wristAlignment
            };
          }
        }
      }
    }
  }

  report.sides[side] = best;
  console.log(side + ' best reach candidates: ' + JSON.stringify(best));
}

// Write diagnostics before assertions, so CI always uploads both sides even
// when a reach requirement fails.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(root, 'render-output', 'hand-reach-report.json');
fs.mkdirSync(path.dirname(reportPath), {recursive: true});
report.pass = Object.values(report.sides).every(result =>
  result.belly.distance < report.threshold && result.chest.distance < report.threshold);
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log('Hand reach report: ' + reportPath);
console.log(JSON.stringify(report, null, 2));

for (const [side, result] of Object.entries(report.sides)) {
  assert.ok(result.belly.distance < report.threshold,
    side + ' hand should reach the anterior belly region; best distance='
      + result.belly.distance.toFixed(4) + ' pose=' + JSON.stringify(result.belly.pose));
  assert.ok(result.chest.distance < report.threshold,
    side + ' hand should reach the anterior chest region; best distance='
      + result.chest.distance.toFixed(4) + ' pose=' + JSON.stringify(result.chest.pose));
}
console.log('Hand reach regression passed.');

joints.setPose();
for (let i = 0; i < 300 && joints.active; i++) joints.update(clock += 1 / 60);
upper.dispose();
material.dispose();
torsoGeometry.dispose();

// The application uses a local, ignored body-surface-data.json to construct
// its measured/parametric torso. Run the same reach sweep against that exact
// production geometry whenever it is present. CI intentionally has no access
// to this private runtime asset, so its synthetic baseline remains mandatory.
const args = process.argv.slice(2);
const requireReal = args.includes('--require-real');
const realDataArgument = args.find(arg => arg !== '--require-real');
const realDataPath = path.resolve(realDataArgument ?? 'body-surface-data.json');

if (!fs.existsSync(realDataPath)) {
  if (requireReal) {
    throw new Error('Real body reach was required, but the body data file was not found: '
      + realDataPath + '. Pass the actual body-surface-data.json path.');
  }
  console.log('SKIPPED real-body reach: ' + realDataPath + ' not found. '
    + 'Use --require-real to make this a hard failure.');
} else {
  const bodyData = JSON.parse(fs.readFileSync(realDataPath, 'utf8'));
  assert.equal(bodyData.schema, 'body-surface-data-v1',
    'Real reach data must use the production body-surface-data-v1 schema.');
  const config = bodyData.data?.config ?? bodyData.config;
  assert.ok(config && Number.isFinite(config.navelHeight)
      && Number.isFinite(config.lowerAbdomenY),
    'Real body data must include navelHeight and lowerAbdomenY.');

  const realGroup = new THREE.Group();
  const realMaterial = new THREE.MeshBasicMaterial();
  const realBody = createParametricBody({
    THREE, bodyGroup: realGroup, material: realMaterial, bodyData
  });
  const realUpper = attachUpperBody({
    THREE, body: realBody, bodyGroup: realGroup, material: realMaterial
  });
  const realHandRig = createHandRig({
    geometry: realUpper.mesh.geometry, hands: realUpper.hands
  });
  const realJoints = createJoints({
    THREE,
    bodyGroup: realGroup,
    meshes: [...realBody.meshes, ...realUpper.meshes],
    hands: realUpper.hands,
    handRig: realHandRig
  });

  // uv.y on the production torso is (source height - lower abdomen) / 1.72.
  // Center the belly target on the data's actual navel height, not a synthetic
  // scene-height fraction. Keep only anterior vertices near the midline.
  const realTorso = realBody.bodyMesh;
  const realPosition = realTorso.geometry.getAttribute('position');
  const realNormal = realTorso.geometry.getAttribute('normal');
  const realUv = realTorso.geometry.getAttribute('uv');
  const navelV = (config.navelHeight - config.lowerAbdomenY) / 1.72;
  const bellyHalfBand = 0.16;
  const realBellyVertices = [];
  for (let i = 0; i < realPosition.count; i++) {
    if (Math.abs(realUv.getY(i) - navelV) > bellyHalfBand) continue;
    if (Math.abs(realPosition.getX(i)) > 0.14 * 7.68) continue;
    if (realNormal.getY(i) < 0.48) continue;
    realBellyVertices.push(i);
  }
  const realChestVertices = collectSurfaceVertices(realUpper.mesh, 0.675, 0.765, 0.14);
  assert.ok(realBellyVertices.length > 40,
    'Real torso has too few anterior navel/belly samples: ' + realBellyVertices.length
      + ' (navel uv=' + navelV.toFixed(4) + ')');
  assert.ok(realChestVertices.length > 40,
    'Real upper-body mesh has too few anterior chest samples: ' + realChestVertices.length);

  const realReport = {
    dataSchema: bodyData.schema,
    dataFile: path.basename(realDataPath),
    geometrySource: 'production createParametricBody + attachUpperBody + SDF hand rig',
    bellyDefinition: {
      source: 'production torso uv.y centered on config.navelHeight',
      navelV,
      halfBand: bellyHalfBand,
      vertices: realBellyVertices.length
    },
    chestDefinition: {
      source: 'profiled upper-body anterior chest surface',
      vertices: realChestVertices.length
    },
    threshold: 0.18,
    maximumTipPenetrationEstimate: 0.02,
    penetrationMetric: 'negative closest-vertex normal offset at the nearest fingertip',
    pass: false,
    sides: {}
  };

  let realClock = 0;
  const realElevations = [0, 30, 60, 90];
  const realSwings = [-40, 0, 40, 90];
  const realReaches = [-65, -20, 25, 70, 105];
  const realRotations = [-55, 0, 40, 79];
  const realElbows = [0, 45, 90, 130];

  for (const side of ['left', 'right']) {
    const best = {
      belly: {distance: Infinity, pose: null},
      chest: {distance: Infinity, pose: null}
    };
    for (const elevation of realElevations) {
      for (const swing of realSwings) {
        for (const reach of realReaches) {
          for (const rotation of realRotations) {
            for (const elbow of realElbows) {
              const pose = {
                [side + 'Shoulder']: elevation,
                [side + 'ShoulderSwing']: swing,
                [side + 'ShoulderReach']: reach,
                [side + 'ShoulderRotation']: rotation,
                [side + 'Elbow']: elbow
              };
              realJoints.setPose(pose);
              realJoints.update(realClock += 1 / 60);
              const tips = fingertips(realJoints.posedSkeleton(), side);
              assert.equal(tips.length, 5, side + ' real-data hand exposes five fingertips');
              const belly = minimumDistance(tips, realTorso, realBellyVertices);
              const chest = minimumDistance(tips, realUpper.mesh, realChestVertices);
              if (belly.distance < best.belly.distance) best.belly = {...belly, pose};
              if (chest.distance < best.chest.distance) best.chest = {...chest, pose};
            }
          }
        }
      }
    }
    realReport.sides[side] = best;
    console.log(side + ' real-body reach candidates: ' + JSON.stringify(best));
  }

  realReport.pass = Object.values(realReport.sides).every(result =>
    result.belly.distance < realReport.threshold
    && result.chest.distance < realReport.threshold
    && result.belly.penetrationEstimate <= realReport.maximumTipPenetrationEstimate
    && result.chest.penetrationEstimate <= realReport.maximumTipPenetrationEstimate);
  const realReportPath = path.join(root, 'render-output', 'hand-reach-real-report.json');
  fs.mkdirSync(path.dirname(realReportPath), {recursive: true});
  fs.writeFileSync(realReportPath, JSON.stringify(realReport, null, 2) + '\n');
  console.log('Real-body hand reach report: ' + realReportPath);
  console.log(JSON.stringify(realReport, null, 2));

  for (const [side, result] of Object.entries(realReport.sides)) {
    assert.ok(result.belly.distance < realReport.threshold,
      side + ' hand should reach the real anterior belly; best distance='
        + result.belly.distance.toFixed(4) + ' pose=' + JSON.stringify(result.belly.pose));
    assert.ok(result.chest.distance < realReport.threshold,
      side + ' hand should reach the real anterior chest; best distance='
        + result.chest.distance.toFixed(4) + ' pose=' + JSON.stringify(result.chest.pose));
    assert.ok(result.belly.penetrationEstimate <= realReport.maximumTipPenetrationEstimate,
      side + ' belly fingertip penetration estimate exceeds limit: '
        + result.belly.penetrationEstimate.toFixed(4));
    assert.ok(result.chest.penetrationEstimate <= realReport.maximumTipPenetrationEstimate,
      side + ' chest fingertip penetration estimate exceeds limit: '
        + result.chest.penetrationEstimate.toFixed(4));
  }
  console.log('Real-body hand reach regression passed.');
  realJoints.setPose();
  for (let i = 0; i < 300 && realJoints.active; i++) realJoints.update(realClock += 1 / 60);
  realUpper.dispose();
  realBody.dispose();
  realMaterial.dispose();
}
