#!/usr/bin/env node
// Inner-bridge regressions: topology, seams, creases, normals and deformation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {createParametricBody} from '../src/fabric/parametric-body.js';
import {createSoftSkin} from '../src/fabric/soft-skin.js';

const file = process.argv[2] ?? 'body-surface-data.json';
const body = createParametricBody({THREE, bodyGroup: new THREE.Group(),
  material: new THREE.MeshStandardMaterial(), bodyData: JSON.parse(fs.readFileSync(file, 'utf8'))});
const bridge = body.bridgeMesh, position = bridge.geometry.attributes.position;
const index = bridge.geometry.index.array, columns = 257;
const at = (attribute, i) => new THREE.Vector3().fromBufferAttribute(attribute, i);

const edges = new Map();
for (let f = 0; f < index.length; f += 3) {
  const [a, b, c] = [0, 1, 2].map(k => at(position, index[f + k]));
  const normal = b.sub(a).cross(c.sub(a)).normalize();
  for (let k = 0; k < 3; k++) {
    const key = [index[f + k], index[f + (k + 1) % 3]].sort((x, y) => x - y).join(':');
    edges.set(key, [...(edges.get(key) ?? []), normal]);
  }
}
const angles = [];
for (const faces of edges.values()) {
  assert.ok(faces.length <= 2, 'non-manifold bridge edge');
  if (faces.length === 2) angles.push(THREE.MathUtils.radToDeg(faces[0].angleTo(faces[1])));
}
angles.sort((a, b) => a - b);
const creases = {p999: angles[Math.floor(angles.length * 0.999)], sharp: angles.filter(a => a > 30).length};
console.log('creases', JSON.stringify(creases));

const worstCreases = [...edges.entries()]
  .filter(([, faces]) => faces.length === 2)
  .map(([key, faces]) => {
    const vertices = key.split(':').map(Number);
    return {
      angle: THREE.MathUtils.radToDeg(faces[0].angleTo(faces[1])),
      vertices,
      grid: vertices.map(vertex => ({
        row: Math.floor(vertex / columns),
        column: vertex % columns
      }))
    };
  })
  .sort((a, b) => b.angle - a.angle)
  .slice(0, 30);

console.log('worst-creases', JSON.stringify(worstCreases));

const refinement = bridge.geometry.userData.surfaceRefinement ?? {};
const centerGrooveOffset = bridge.geometry.getAttribute('centerGrooveOffset');
assert.ok(centerGrooveOffset && centerGrooveOffset.count === position.count,
  'missing center groove displacement diagnostic attribute');
let minimumCleftOffset = 0;
for (const value of centerGrooveOffset.array) minimumCleftOffset = Math.min(minimumCleftOffset, value);
const referenceCm = 0.04824121; // project scene units per STL centimetre
const sceneUnitsPerMeter = referenceCm * 100;
const minimumCleftOffsetMeters = minimumCleftOffset / sceneUnitsPerMeter;
// The anterior midline has a restrained recessed separation, not a raised cord.
assert.ok(minimumCleftOffsetMeters < -0.0003 && minimumCleftOffsetMeters >= -0.0007,
  'central separation is missing or too deep: ' + minimumCleftOffsetMeters);
assert.ok(centerGrooveOffset.array.every(value => value <= 1e-8),
  'center groove displacement must be recessed, never raised');

const foldAttributes = {
  inner: bridge.geometry.getAttribute('innerMedialFoldOffset')
};
for (const [name, attribute] of Object.entries(foldAttributes)) {
  assert.ok(attribute && attribute.count === position.count,
    'missing ' + name + ' bridge-fold diagnostic');
}
const maximum = attribute => attribute.array.reduce((value, sample) => Math.max(value, sample), 0);
const minimum = attribute => attribute.array.reduce((value, sample) => Math.min(value, sample), 0);
const innerMaximumMeters = maximum(foldAttributes.inner) / sceneUnitsPerMeter;
assert.ok(innerMaximumMeters >= 0.0008 && innerMaximumMeters <= 0.0016,
  'paired inner medial folds are missing or too prominent: ' + innerMaximumMeters);

const peakIndex = attribute => {
  let bestIndex = 0, bestValue = -Infinity;
  for (let i = 0; i < attribute.count; i++) {
    const value = attribute.getX(i);
    if (value > bestValue) { bestValue = value; bestIndex = i; }
  }
  return bestIndex;
};
const troughIndex = attribute => {
  let bestIndex = 0, bestValue = Infinity;
  for (let i = 0; i < attribute.count; i++) {
    const value = attribute.getX(i);
    if (value < bestValue) { bestValue = value; bestIndex = i; }
  }
  return bestIndex;
};
const lateralOffsetCm = (attribute, vertex) =>
  Math.abs(attribute.getX(vertex)) / referenceCm;
const innerPeakIndex = peakIndex(foldAttributes.inner);
const innerFoldCenterCm = lateralOffsetCm(position, innerPeakIndex);

const legFoldProfiles = body.legMeshes.map((mesh, index) => {
  const legPosition = mesh.geometry.getAttribute('position');
  const outer = mesh.geometry.getAttribute('outerMedialFoldOffset');
  const sulcus = mesh.geometry.getAttribute('medialGrooveOffset');
  assert.ok(outer && outer.count === legPosition.count,
    'missing outer ridge diagnostic on leg ' + index);
  assert.ok(sulcus && sulcus.count === legPosition.count,
    'missing sulcus diagnostic on leg ' + index);
  const outerMaximumMeters = maximum(outer) / sceneUnitsPerMeter;
  const sulcusDepthMeters = Math.abs(minimum(sulcus)) / sceneUnitsPerMeter;
  assert.ok(outerMaximumMeters > 0.0015 && outerMaximumMeters <= 0.002801,
    'outer ridge is missing or exceeds its 2.8 mm cap on leg ' + index + ': ' + outerMaximumMeters);
  assert.ok(sulcusDepthMeters > 0.00035 && sulcusDepthMeters <= 0.000851,
    'recessed sulcus is missing or exceeds its 0.85 mm cap on leg ' + index + ': ' + sulcusDepthMeters);
  const outerPeak = peakIndex(outer);
  const sulcusTrough = troughIndex(sulcus);
  const outerCenterCm = lateralOffsetCm(legPosition, outerPeak);
  const sulcusCenterCm = lateralOffsetCm(legPosition, sulcusTrough);
  assert.ok(outerCenterCm >= 1.0 && outerCenterCm <= 2.6,
    'outer ridge is outside the scan-derived 1.0–2.6 cm band on leg ' + index + ': ' + outerCenterCm);
  assert.ok(sulcusCenterCm >= 0.5 && sulcusCenterCm <= 1.5,
    'sulcus is outside the scan-derived 0.5–1.5 cm recess band on leg ' + index + ': ' + sulcusCenterCm);
  return {side: index === 0 ? 'left' : 'right',
    outerMaximumMeters, outerCenterCm, sulcusDepthMeters, sulcusCenterCm};
});
const outerAmplitudeDifferenceMeters = Math.abs(
  legFoldProfiles[0].outerMaximumMeters - legFoldProfiles[1].outerMaximumMeters);
assert.ok(outerAmplitudeDifferenceMeters < 0.001,
  'outer ridge amplitude differs between paired legs by more than 1 mm: '
    + outerAmplitudeDifferenceMeters);
assert.ok(Math.abs(legFoldProfiles[0].outerCenterCm - legFoldProfiles[1].outerCenterCm) < 0.5,
  'outer ridge position is not bilaterally consistent: ' + JSON.stringify(legFoldProfiles));

const featureLocations = {
  outerFoldCenterCm: legFoldProfiles.map(profile => profile.outerCenterCm),
  innerFoldCenterCm,
  sulcusCenterCm: legFoldProfiles.map(profile => profile.sulcusCenterCm)
};

let maximumFoldAsymmetry = 0;
for (let row = 0; row < position.count / columns; row++) {
  for (const attribute of Object.values(foldAttributes)) {
    const first = row * columns;
    const last = first + columns - 1;
    assert.ok(Math.abs(attribute.getX(first)) < 1e-8
      && Math.abs(attribute.getX(last)) < 1e-8,
    'medial fold must fade to zero at bridge attachment edges');
    for (let column = 0; column <= 128; column++) {
      maximumFoldAsymmetry = Math.max(maximumFoldAsymmetry,
        Math.abs(attribute.getX(first + column)
          - attribute.getX(first + columns - 1 - column)));
    }
  }
}
assert.ok(maximumFoldAsymmetry < 1e-6,
  'medial folds must remain bilaterally symmetric: ' + maximumFoldAsymmetry);

const anteriorGroinOffset = bridge.geometry.getAttribute('anteriorGroinOffset');
assert.ok(anteriorGroinOffset && anteriorGroinOffset.count === position.count,
  'missing integrated anterior groin contour diagnostic');
let maximumAnteriorGroinMeters = 0;
let maximumAnteriorGroinAsymmetry = 0;
for (let row = 0; row < position.count / columns; row++) {
  const first = row * columns;
  assert.ok(Math.abs(anteriorGroinOffset.getX(first)) < 1e-8
    && Math.abs(anteriorGroinOffset.getX(first + columns - 1)) < 1e-8,
  'anterior groin contour moved a bridge attachment edge at row ' + row);
  for (let column = 0; column <= 128; column++) {
    const value = anteriorGroinOffset.getX(first + column);
    maximumAnteriorGroinMeters = Math.max(maximumAnteriorGroinMeters, value);
    maximumAnteriorGroinAsymmetry = Math.max(maximumAnteriorGroinAsymmetry,
      Math.abs(value - anteriorGroinOffset.getX(first + columns - 1 - column)));
  }
}
maximumAnteriorGroinMeters /= sceneUnitsPerMeter;
assert.ok(maximumAnteriorGroinMeters > 0.0015 && maximumAnteriorGroinMeters < 0.005,
  'paired anterior groin contour is outside its 1.5-5 mm design band: ' + maximumAnteriorGroinMeters);
assert.ok(maximumAnteriorGroinAsymmetry < 1e-6,
  'anterior groin contours must remain bilaterally symmetric: ' + maximumAnteriorGroinAsymmetry);
const sectionAnteriorWeight = refinement.sectionAnteriorWeight ?? [];
assert.equal(sectionAnteriorWeight.length, position.count / columns,
  'bridge refinement is missing its anterior-facing mask');
for (let row = 0; row < sectionAnteriorWeight.length; row++) {
  if (sectionAnteriorWeight[row] > 0.05) continue;
  for (let column = 0; column < columns; column++) {
    assert.ok(Math.abs(anteriorGroinOffset.getX(row * columns + column)) < 1e-8,
      'anterior groin contour leaked onto posterior row ' + row);
  }
}

const anteriorPelvicPadOffset = bridge.geometry.getAttribute('anteriorPelvicPadOffset');
assert.ok(anteriorPelvicPadOffset && anteriorPelvicPadOffset.count === position.count,
  'missing integrated anterior pelvic mound diagnostic');
let maximumAnteriorPelvicPadMeters = 0;
let maximumAnteriorPelvicPadAsymmetry = 0;
for (let row = 0; row < position.count / columns; row++) {
  const first = row * columns;
  assert.ok(Math.abs(anteriorPelvicPadOffset.getX(first)) < 1e-8
    && Math.abs(anteriorPelvicPadOffset.getX(first + columns - 1)) < 1e-8,
  'anterior pelvic mound moved a bridge attachment edge at row ' + row);
  for (let column = 0; column <= 128; column++) {
    const value = anteriorPelvicPadOffset.getX(first + column);
    maximumAnteriorPelvicPadMeters = Math.max(maximumAnteriorPelvicPadMeters, value);
    maximumAnteriorPelvicPadAsymmetry = Math.max(maximumAnteriorPelvicPadAsymmetry,
      Math.abs(value - anteriorPelvicPadOffset.getX(first + columns - 1 - column)));
  }
}
maximumAnteriorPelvicPadMeters /= sceneUnitsPerMeter;
assert.ok(maximumAnteriorPelvicPadMeters >= 0.007 && maximumAnteriorPelvicPadMeters <= 0.011,
  'central anterior pelvic volume is outside its 7-11 mm design band: ' + maximumAnteriorPelvicPadMeters);
assert.ok(maximumAnteriorPelvicPadAsymmetry < 1e-6,
  'central anterior pelvic volume must remain bilaterally symmetric: ' + maximumAnteriorPelvicPadAsymmetry);
for (let row = 0; row < sectionAnteriorWeight.length; row++) {
  if (sectionAnteriorWeight[row] > 0.05) continue;
  for (let column = 0; column < columns; column++) {
    assert.ok(Math.abs(anteriorPelvicPadOffset.getX(row * columns + column)) < 1e-8,
      'anterior pelvic mound leaked onto posterior row ' + row);
  }
}
console.log('medial-fold-profile', JSON.stringify({
  innerMaximumMeters,
  legFoldProfiles,
  outerAmplitudeDifferenceMeters,
  maximumBridgeAsymmetryMeters: maximumFoldAsymmetry / sceneUnitsPerMeter,
  featureLocations
}));

// Scan-derived front-center carry: the averaged reference keeps its anterior
// surface nearly flush across the fork, while the uncarried bridge hangs well
// behind its own attachment edges there. The carry attribute must exist, stay
// symmetric, vanish at the seams and peak in the measured physical band.
const frontCenterCarry = bridge.geometry.getAttribute('frontCenterCarryOffset');
assert.ok(frontCenterCarry && frontCenterCarry.count === position.count,
  'missing front-center carry diagnostic attribute');
let maximumCarryMeters = 0;
let maximumCarryAsymmetry = 0;
for (let row = 0; row < position.count / columns; row++) {
  const first = row * columns;
  assert.ok(Math.abs(frontCenterCarry.getX(first)) < 1e-8
    && Math.abs(frontCenterCarry.getX(first + columns - 1)) < 1e-8,
  'front-center carry moved a bridge/leg attachment edge at row ' + row);
  for (let column = 0; column <= 128; column++) {
    maximumCarryMeters = Math.max(maximumCarryMeters, frontCenterCarry.getX(first + column));
    maximumCarryAsymmetry = Math.max(maximumCarryAsymmetry,
      Math.abs(frontCenterCarry.getX(first + column)
        - frontCenterCarry.getX(first + columns - 1 - column)));
  }
}
maximumCarryMeters /= sceneUnitsPerMeter;
assert.ok(maximumCarryMeters > 0.010 && maximumCarryMeters <= 0.030,
  'front-center carry peak is outside the scan-derived 1.0-3.0 cm band: '
    + maximumCarryMeters);
assert.ok(maximumCarryAsymmetry < 1e-6,
  'front-center carry must remain bilaterally symmetric: ' + maximumCarryAsymmetry);

// The carry is fitted only to the fork band; nothing may leak above it, and
// inside the band the bridge's transverse centre must ride level with (not
// behind) its own attachment edges on the legs.
const sectionHeights = refinement.sectionHeightsMeters ?? [];
const sectionFrontArc = refinement.sectionFrontArc ?? [];
assert.equal(sectionHeights.length, position.count / columns,
  'bridge refinement is missing its per-section heights');
let forkHeight = Infinity;
for (const height of sectionHeights) forkHeight = Math.min(forkHeight, height);
for (let row = 0; row < sectionHeights.length; row++) {
  if (sectionHeights[row] > forkHeight + 0.155) {
    for (let column = 0; column < columns; column++) {
      assert.ok(Math.abs(frontCenterCarry.getX(row * columns + column)) < 1e-8,
        'front-center carry leaked above the fork band at row ' + row);
    }
  }
}
let worstSagCm = 0;
let worstSagRow = -1;
for (let row = 0; row < sectionHeights.length; row++) {
  if (sectionHeights[row] > forkHeight + 0.155) continue;
  if (sectionFrontArc.length !== sectionHeights.length
    || sectionFrontArc[row] > 0.02 * Math.PI) continue; // anterior strip only
  const first = row * columns;
  const edgeDepth = Math.max(position.getY(first), position.getY(first + columns - 1));
  let centreDepth = -Infinity;
  for (let column = 96; column <= 160; column++) {
    centreDepth = Math.max(centreDepth, position.getY(first + column));
  }
  const sagCm = (edgeDepth - centreDepth) / referenceCm;
  if (sagCm > worstSagCm) { worstSagCm = sagCm; worstSagRow = row; }
}
assert.ok(worstSagCm < 0.5,
  'bridge fork rows sag behind their attachment edges by ' + worstSagCm.toFixed(2)
    + ' cm (row ' + worstSagRow + ')');
console.log('front-center transition-carry', JSON.stringify({
  maximumCarryMeters,
  worstSagCm: Number(worstSagCm.toFixed(3)),
  worstSagRow,
  forkHeightSceneUnits: forkHeight
}));

// Anatomical rear pelvic detail on the rear band: rear pelvic center mound,
// flanking paired rear recesses and outer rear recesses, posterior-transition dip
// and a posterior centerline seam line. The per-part reference profiles measure the
// anterior surface only, so the placement is anatomical (rearward arc
// distance from the fork pole, exposed per section) and the amplitudes are
// asserted against their soft-tissue design band. The relief must stay
// symmetric, keep every seam vertex pinned, and be confined to the
// rear pelvic transition — nothing on the anterior strip, through the pole, or past the
// posterior transition.
const rearPelvicOffset = bridge.geometry.getAttribute('rearPelvicOffset');
assert.ok(rearPelvicOffset && rearPelvicOffset.count === position.count,
  'missing rear pelvic detail diagnostic attribute');
const sectionRearArc = refinement.sectionRearArcCm ?? [];
assert.equal(sectionRearArc.length, position.count / columns,
  'bridge refinement is missing its per-section rear arc chain');
let maximumRearPelvicMeters = 0;
let minimumRearPelvicCm = 0;
let maximumRearPelvicAsymmetry = 0;
for (let row = 0; row < position.count / columns; row++) {
  const first = row * columns;
  assert.ok(Math.abs(rearPelvicOffset.getX(first)) < 1e-8
    && Math.abs(rearPelvicOffset.getX(first + columns - 1)) < 1e-8,
  'rear pelvic detail moved a bridge/leg attachment edge at row ' + row);
  for (let column = 0; column <= 128; column++) {
    const value = rearPelvicOffset.getX(first + column);
    maximumRearPelvicMeters = Math.max(maximumRearPelvicMeters, value);
    minimumRearPelvicCm = Math.min(minimumRearPelvicCm, value / referenceCm);
    maximumRearPelvicAsymmetry = Math.max(maximumRearPelvicAsymmetry,
      Math.abs(value - rearPelvicOffset.getX(first + columns - 1 - column)));
  }
}
maximumRearPelvicMeters /= sceneUnitsPerMeter;
assert.ok(maximumRearPelvicMeters > 0.002 && maximumRearPelvicMeters <= 0.006,
  'rear pelvic center mound peak is outside the 2-6 mm band: ' + maximumRearPelvicMeters);
assert.ok(minimumRearPelvicCm < -0.08,
  'paired rear recesses are missing: ' + minimumRearPelvicCm);
assert.ok(maximumRearPelvicAsymmetry < 1e-6,
  'rear pelvic detail must remain bilaterally symmetric: ' + maximumRearPelvicAsymmetry);

const perinealPlateauOffset = bridge.geometry.getAttribute('perinealPlateauOffset');
assert.ok(perinealPlateauOffset && perinealPlateauOffset.count === position.count,
  'missing perineal plateau diagnostic attribute');
let maximumPerinealPlateauMeters = 0;
let maximumPerinealPlateauAsymmetry = 0;
for (let row = 0; row < position.count / columns; row++) {
  const first = row * columns;
  assert.ok(Math.abs(perinealPlateauOffset.getX(first)) < 1e-8
    && Math.abs(perinealPlateauOffset.getX(first + columns - 1)) < 1e-8,
  'perineal plateau moved a bridge attachment edge at row ' + row);
  for (let column = 0; column <= 128; column++) {
    const value = perinealPlateauOffset.getX(first + column);
    maximumPerinealPlateauMeters = Math.max(maximumPerinealPlateauMeters, value);
    maximumPerinealPlateauAsymmetry = Math.max(maximumPerinealPlateauAsymmetry,
      Math.abs(value - perinealPlateauOffset.getX(first + columns - 1 - column)));
  }
}
maximumPerinealPlateauMeters /= sceneUnitsPerMeter;
assert.ok(maximumPerinealPlateauMeters > 0.0015 && maximumPerinealPlateauMeters <= 0.0032,
  'perineal transition volume is outside its 1.5-3.2 mm band: ' + maximumPerinealPlateauMeters);
assert.ok(maximumPerinealPlateauAsymmetry < 1e-6,
  'perineal plateau must remain bilaterally symmetric: ' + maximumPerinealPlateauAsymmetry);

// Confinement: exactly zero through the pole onto the anterior strip and
// past the posterior transition on the rear band.
for (let row = 0; row < sectionFrontArc.length; row++) {
  if (sectionFrontArc[row] > 0.005 * Math.PI && sectionRearArc[row] < 6.0) continue;
  for (let column = 0; column < columns; column++) {
    assert.ok(Math.abs(rearPelvicOffset.getX(row * columns + column)) < 1e-8,
      'rear pelvic detail leaked outside the rear pelvic transition at row ' + row);
  }
}

// Placement and shape: the mound peaks on the rear pelvic transition behind the pole and
// well ahead of the posterior-transition dip, stands clear of its flanking
// hollows, and a narrow centerline seam line reads between mound and dip.
const rearPelvicMidlineCm = row => rearPelvicOffset.getX(row * columns + 128) / referenceCm;
const rearPelvicAtLateralCm = (row, lateralCm) => {
  const first = row * columns;
  const a = at(position, first), b = at(position, first + columns - 1);
  const column = Math.round(128 + lateralCm / (a.distanceTo(b) / referenceCm) * 256);
  return rearPelvicOffset.getX(first + column) / referenceCm;
};
let domeRow = -1;
let dipRow = -1;
for (let row = 0; row < sectionRearArc.length; row++) {
  if (domeRow < 0 || rearPelvicMidlineCm(row) > rearPelvicMidlineCm(domeRow)) domeRow = row;
  if (dipRow < 0 || rearPelvicMidlineCm(row) < rearPelvicMidlineCm(dipRow)) dipRow = row;
}
assert.ok(sectionRearArc[domeRow] > 0.3 && sectionRearArc[domeRow] < 3.0,
  'rear pelvic center mound peaked outside the rear pelvic band at arc '
    + sectionRearArc[domeRow]);
assert.ok(sectionRearArc[dipRow] > sectionRearArc[domeRow] + 0.6,
  'posterior-transition dip is not behind the rear pelvic body');
assert.ok(rearPelvicMidlineCm(domeRow)
    - Math.max(rearPelvicAtLateralCm(domeRow, 1.5), rearPelvicAtLateralCm(domeRow, -1.5)) > 0.15,
  'rear pelvic center mound does not stand above its flanks');
console.log('rear pelvic-detail', JSON.stringify({
  maximumRearPelvicMeters,
  minimumRearPelvicCm: Number(minimumRearPelvicCm.toFixed(3)),
  domeRow,
  domeRearArcCm: Number(sectionRearArc[domeRow].toFixed(2)),
  dipRow,
  dipRearArcCm: Number(sectionRearArc[dipRow].toFixed(2))
}));

for (let row = 0; row < position.count / columns; row++) {
  assert.ok(Math.abs(centerGrooveOffset.getX(row * columns)) < 1e-8
    && Math.abs(centerGrooveOffset.getX(row * columns + columns - 1)) < 1e-8,
  'center groove must fade to zero at bridge attachment edges, row ' + row);
}

const sampleColumns = [
  0, 1, 2, 3, 4, 8, 16, 32, 40,
  64, 96, 120, 126, 127, 128, 129, 130,
  136, 160, 192, 216, 240, 248, 252, 253, 254, 255, 256
];

const offsetAttributes = [
  'surfaceOffset',
  'centralBlendOffset',
  'localizedFeatureOffset',
  'centerGrooveOffset',
  'anteriorFoldOffset',
  'outerMedialFoldOffset',
  'innerMedialFoldOffset',
  'medialGrooveOffset',
  'frontCenterCarryOffset',
  'rearPelvicOffset',
  'anteriorGroinOffset',
  'anteriorPelvicPadOffset',
  'perinealPlateauOffset'
];

const diagnosticRows = [49, 50].map(row => ({
  row,
  sectionHeight: refinement.sectionHeightsMeters?.[row] ?? null,
  samples: sampleColumns.map(column => {
    const vertex = row * columns + column;

    const offsets = Object.fromEntries(
      offsetAttributes.map(name => {
        const attribute = bridge.geometry.getAttribute(name);
        return [
          name,
          attribute && vertex < attribute.count
            ? attribute.getX(vertex)
            : null
        ];
      })
    );

    return {
      column,
      vertex,
      position: [
        position.getX(vertex),
        position.getY(vertex),
        position.getZ(vertex)
      ],
      offsets
    };
  })
}));

console.log('crease-row-details', JSON.stringify({
  profile: refinement.profile,
  centralBlendAmplitudeMeters: refinement.centralBlendAmplitudeMeters,
  localizedFeatureAmplitudeMeters: refinement.localizedFeatureAmplitudeMeters,
  centerGrooveAmplitudeMeters: refinement.centerGrooveAmplitudeMeters,
  maximumCleftDisplacementMeters: refinement.maximumCleftDisplacementMeters,
  minimumCleftOffsetMeters,
  maximumDisplacementMeters: refinement.maximumDisplacementMeters,
  rows: diagnosticRows
}));

// Every used attachment vertex must coincide with a leg vertex.
const used = new Set(index);
const seam = [...used].filter(i => i % columns === 0 || i % columns === columns - 1);
const pairs = seam.map(i => {
  const p = at(position, i);
  for (const mesh of body.legMeshes) {
    const q = mesh.geometry.attributes.position;
    for (let j = 0; j < q.count; j++) if (p.distanceToSquared(at(q, j)) < 1e-10) return [i, mesh, j];
  }
  assert.fail('bridge vertex ' + i + ' is detached from the legs');
});
for (const i of used) {
  assert.ok(Math.abs(at(bridge.geometry.attributes.normal, i).length() - 1) < 1e-3, 'bad normal at ' + i);
}

// Seams must stay closed while the soft body moves.
const skin = createSoftSkin({THREE, meshes: body.meshes, rig: body.rig});
skin.bounce();
let gap = 0;
for (let frame = 0; frame < 30; frame++) {
  skin.step(1 / 60);
  for (const [i, mesh, j] of pairs) gap = Math.max(gap, at(position, i).distanceTo(at(mesh.geometry.attributes.position, j)));
}
assert.ok(gap < 1e-4, 'seam opened during motion: ' + gap);
assert.ok(creases.p999 < 95 && creases.sharp < 1350, "bridge creases got worse: " + JSON.stringify(creases));
console.log('Inner bridge tests passed. seam vertices', pairs.length, 'gap', gap);
