import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {
  applyBodyHeight,
  BODY_PARAMETER_FIELDS,
  BODY_REFERENCE_FRAME,
  BODY_PARAMETERS_SCHEMA,
  DEFAULT_BODY_PARAMETERS,
  applyBodyParameterMorph,
  bodyParameterSnapshot,
  normalizeBodyParameters,
  readBodyParameters,
  writeBodyParameters,
  resetBodyParameters
} from '../src/fabric/body-parameters.js';

assert.equal(BODY_PARAMETER_FIELDS.length, 22);
assert.equal(BODY_PARAMETERS_SCHEMA, 'body-parameters-v1');
assert.deepEqual(BODY_REFERENCE_FRAME, {floorZ: -4.54, stature: 7.68, sourceHeightOffset: 4});
assert.equal(normalizeBodyParameters({hipWidth: 0.75}).hipWidth, 0.75);
assert.equal(normalizeBodyParameters({headHeight: 1.25}).headHeight, 1.25);
assert.equal(normalizeBodyParameters({hipWidth: 1.25}).hipWidth, 1.25);
assert.deepEqual({...normalizeBodyParameters()}, {...DEFAULT_BODY_PARAMETERS});
assert.equal(Object.isFrozen(normalizeBodyParameters()), true);
assert.equal(normalizeBodyParameters({values: {thighWidth: 1.1}}).thighWidth, 1.1);
assert.throws(() => normalizeBodyParameters({thighWidth: NaN}), /finite number/);
assert.throws(() => normalizeBodyParameters({thighWidth: null}), /finite number/);
assert.throws(() => { BODY_PARAMETER_FIELDS[0].label = 'mutated'; }, TypeError);
assert.throws(() => normalizeBodyParameters({thighWidth: 1.5}), /between 0.75 and 1.25/);
assert.throws(() => normalizeBodyParameters([]), /must be an object/);
assert.throws(() => normalizeBodyParameters({thighWidht: 1.1}), /Unknown body parameter/);
assert.throws(() => normalizeBodyParameters({values: {thighWidth: 1.1}, typo: true}), /Unknown body parameter/);
assert.throws(() => normalizeBodyParameters({
  schema: 'body-parameters-v0', values: {thighWidth: 1.1}
}), /Unsupported body parameter schema/);
assert.deepEqual(bodyParameterSnapshot({calfWidth: 1.1}), {
  schema: BODY_PARAMETERS_SCHEMA,
  values: {...DEFAULT_BODY_PARAMETERS, calfWidth: 1.1}
});

const values = new Map();
const storage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
  removeItem: key => values.delete(key)
};
assert.equal(writeBodyParameters({thighWidth: 1.12}, storage), true);
assert.equal(readBodyParameters(storage).thighWidth, 1.12);
values.set('cloth-form.body-parameters.v1', '{bad json');
assert.equal(readBodyParameters(storage).thighWidth, 1);
values.set('cloth-form.body-parameters.v1', JSON.stringify({schema: 'old-schema', values: {thighWidth: 1.2}}));
assert.equal(readBodyParameters(storage).thighWidth, 1);
assert.equal(writeBodyParameters({calfWidth: 1.08}, storage), true);
assert.equal(readBodyParameters(storage).calfWidth, 1.08);
assert.equal(resetBodyParameters(storage), true);
assert.equal(readBodyParameters(storage).calfWidth, 1);

function ringGeometry(heights) {
  const angularSegments = 16;
  const columns = angularSegments + 1;
  const positions = [];
  const indices = [];
  for (const height of heights) {
    for (let column = 0; column <= angularSegments; column++) {
      const angle = column / angularSegments * Math.PI * 2;
      positions.push(0.4 + Math.cos(angle) * 0.1, Math.sin(angle) * 0.08, height - 4);
    }
  }
  for (let row = 0; row < heights.length - 1; row++) {
    for (let column = 0; column < angularSegments; column++) {
      const a = row * columns + column, b = a + columns;
      indices.push(a, a + 1, b + 1, a, b + 1, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.userData.bodySurface = {
    kind: 'leg-skin',
    angularSegments,
    verticalRows: heights.length - 1
  };
  return geometry;
}

const heights = [0.8, 1.4, 2.5, 2.95, 3.18];
const untouched = ringGeometry(heights);
const original = untouched.getAttribute('position').array.slice();
const noOp = applyBodyParameterMorph(untouched, DEFAULT_BODY_PARAMETERS, 'legs');
assert.equal(noOp.applied, false);
assert.deepEqual([...untouched.getAttribute('position').array], [...original]);
const irrelevantOnly = ringGeometry(heights);
const irrelevantOriginal = irrelevantOnly.getAttribute('position').array.slice();
const irrelevantNoOp = applyBodyParameterMorph(irrelevantOnly, {calfWidth: 1.2}, 'lower-torso');
assert.equal(irrelevantNoOp.applied, false);
assert.deepEqual([...irrelevantOnly.getAttribute('position').array], [...irrelevantOriginal]);
assert.throws(() => applyBodyParameterMorph(irrelevantOnly, {}, 'unknown-region'), /Unknown body parameter region/);

const shaped = ringGeometry(heights);
const result = applyBodyParameterMorph(shaped, {
  thighWidth: 1.2,
  calfWidth: 0.8,
  hipWidth: 1.1,
  legDepth: 1.15
}, 'legs');
assert.equal(result.applied, true);
assert.ok(result.changedVertices > 0);
assert.ok(result.maximumDisplacement > 0);
assert.ok(result.maximumDisplacement < 0.05);
const position = shaped.getAttribute('position');
const radiusAtRow = row => {
  const centerX = Array.from({length: 16}, (_, c) => position.getX(row * 17 + c)).reduce((a, b) => a + b, 0) / 16;
  const centerY = Array.from({length: 16}, (_, c) => position.getY(row * 17 + c)).reduce((a, b) => a + b, 0) / 16;
  return Math.hypot(position.getX(row * 17) - centerX, position.getY(row * 17) - centerY);
};
assert.ok(radiusAtRow(2) > 0.1, 'thigh width parameter did not expand the thigh ring');
assert.ok(radiusAtRow(0) < 0.14, 'ankle/foot transition changed unexpectedly');
for (let i = 0; i < position.count; i++) {
  assert.ok(Number.isFinite(position.getX(i)) && Number.isFinite(position.getY(i))
    && Number.isFinite(position.getZ(i)), 'Morph produced a non-finite vertex');
}
const normal = shaped.getAttribute('normal');
for (let i = 0; i < normal.count; i++) {
  const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
  assert.ok(Math.abs(length - 1) < 1e-4, 'Morph produced a non-unit normal');
}

function geometryDepthAtRow(geometry, row) {
  const position = geometry.getAttribute('position');
  const columns = 17;
  let centerY = 0;
  for (let column = 0; column < 16; column++) centerY += position.getY(row * columns + column);
  centerY /= 16;
  return Math.abs(position.getY(row * columns + 4) - centerY);
}

function assertValidSurfaceGeometry(geometry, label) {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  for (let i = 0; i < position.count; i++) {
    assert.ok(Number.isFinite(position.getX(i)) && Number.isFinite(position.getY(i))
      && Number.isFinite(position.getZ(i)), label + ': non-finite position');
    const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
    assert.ok(Number.isFinite(length) && Math.abs(length - 1) < 1e-4,
      label + ': invalid normal');
  }
  const indices = geometry.index.array;
  for (let i = 0; i < indices.length; i += 3) {
    const a = new THREE.Vector3().fromBufferAttribute(position, indices[i]);
    const b = new THREE.Vector3().fromBufferAttribute(position, indices[i + 1]);
    const c = new THREE.Vector3().fromBufferAttribute(position, indices[i + 2]);
    assert.ok(b.sub(a).cross(c.sub(a)).lengthSq() > 1e-14,
      label + ': collapsed triangle');
  }
}

function geometryRadiusAtRow(geometry, row) {
  const position = geometry.getAttribute('position');
  const columns = 17;
  let centerX = 0, centerY = 0;
  for (let column = 0; column < 16; column++) {
    centerX += position.getX(row * columns + column);
    centerY += position.getY(row * columns + column);
  }
  centerX /= 16;
  centerY /= 16;
  return Math.hypot(position.getX(row * columns) - centerX,
    position.getY(row * columns) - centerY);
}

const lowerTorsoReference = ringGeometry([3.6, 3.9, 4.2, 4.4, 4.65]);
const lowerTorso = ringGeometry([3.6, 3.9, 4.2, 4.4, 4.65]);
const lowerTorsoResult = applyBodyParameterMorph(lowerTorso, {
  torsoWidth: 1.1, torsoDepth: 1.15, abdomenWidth: 1.2, abdomenDepth: 1.1, waistWidth: 1.2
}, 'lower-torso');
assert.ok(lowerTorsoResult.applied, 'Lower torso parameters did not change the torso surface');
const lowerTorsoReferenceRadius = geometryRadiusAtRow(lowerTorsoReference, 3);
const lowerTorsoVariantRadius = geometryRadiusAtRow(lowerTorso, 3);
assert.ok(lowerTorsoVariantRadius > lowerTorsoReferenceRadius * 1.25,
  'Waist width was not applied at the waist/upper-body boundary');
assert.ok(geometryRadiusAtRow(lowerTorso, 0) > geometryRadiusAtRow(lowerTorsoReference, 0) * 1.05,
  'Torso width did not apply to the lower torso');
assert.ok(geometryRadiusAtRow(lowerTorso, 1) > geometryRadiusAtRow(lowerTorsoReference, 1) * 1.25,
  'Abdomen width did not affect the abdominal region');
const pelvisReference = ringGeometry([3.5, 3.7, 3.9]);
const pelvisVariant = ringGeometry([3.5, 3.7, 3.9]);
assert.equal(applyBodyParameterMorph(pelvisVariant, {pelvisWidth: 1.2, pelvisDepth: 1.1}, 'pelvis').applied, true);
assert.ok(geometryRadiusAtRow(pelvisVariant, 1) > geometryRadiusAtRow(pelvisReference, 1) * 1.15,
  'Pelvis width parameter did not expand its cross-section');
assert.ok(geometryDepthAtRow(lowerTorso, 1) > geometryDepthAtRow(lowerTorsoReference, 1) * 1.05,
  'Abdomen depth did not affect the abdominal region');
assertValidSurfaceGeometry(lowerTorso, 'lower torso');
assertValidSurfaceGeometry(pelvisVariant, 'pelvis');

const upperReference = createUpperBodyGeometry();
const upperExplicitDefault = createUpperBodyGeometry({bodyParameters: DEFAULT_BODY_PARAMETERS});
assert.deepEqual([...upperReference.getAttribute('position').array],
  [...upperExplicitDefault.getAttribute('position').array],
  'Explicit reference parameters must reproduce the implicit default geometry exactly');
upperExplicitDefault.dispose();
const upperVariant = createUpperBodyGeometry({
  bodyParameters: {
    torsoWidth: 1.12,
    torsoDepth: 1.08,
    waistWidth: 0.9,
    chestWidth: 1.18,
    chestDepth: 1.12,
    shoulderWidth: 1.1,
    armWidth: 1.12,
    armDepth: 0.9
  }
});
const referencePositions = upperReference.getAttribute('position').array;
const variantPositions = upperVariant.getAttribute('position').array;
assert.equal(referencePositions.length, variantPositions.length);
let upperMaximumDelta = 0, upperChangedVertices = 0;
for (let i = 0; i < referencePositions.length; i += 3) {
  const delta = Math.hypot(
    variantPositions[i] - referencePositions[i],
    variantPositions[i + 1] - referencePositions[i + 1],
    variantPositions[i + 2] - referencePositions[i + 2]);
  if (delta > 1e-7) upperChangedVertices++;
  upperMaximumDelta = Math.max(upperMaximumDelta, delta);
}
assert.ok(upperChangedVertices > 0, 'Upper-body parameters did not change any vertices');
assert.ok(upperMaximumDelta > 0.001, 'Upper-body parameter response is too small');
assert.ok([...variantPositions].every(Number.isFinite), 'Upper-body parameterization generated non-finite positions');
upperReference.dispose();
upperVariant.dispose();

console.log(JSON.stringify({
  status: 'valid',
  parameters: BODY_PARAMETER_FIELDS.map(field => field.key),
  lowerBodyMorph: result,
  lowerTorsoMorph: lowerTorsoResult,
  pelvisMorph: 'validated',
  upperBodyMorph: {changedVertices: upperChangedVertices, maximumDisplacement: upperMaximumDelta}
}, null, 2));

// Height sizes the body about the floor: the soles stay where they were.
{
  const THREE = await import('three');
  for (const height of [0.75, 1.25]) {
    const group = new THREE.Group();
    group.rotation.x = -Math.PI / 2;
    group.updateMatrixWorld(true);
    const at = z => group.localToWorld(new THREE.Vector3(0, 0, z));
    const floor = BODY_REFERENCE_FRAME.floorZ, top = floor + BODY_REFERENCE_FRAME.stature;
    const feet = at(floor), stature = at(top).distanceTo(feet);
    applyBodyHeight(group, {height});
    assert.ok(at(floor).distanceTo(feet) < 1e-9);
    assert.ok(Math.abs(at(top).distanceTo(feet) - stature * height) < 1e-9);
  }
}
