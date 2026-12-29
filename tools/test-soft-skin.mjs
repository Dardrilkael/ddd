import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSoftSkin, softSkinTissue, nonlinearResistanceScale, SKIN_TISSUE} from '../src/fabric/soft-skin.js';

const STEP = 1 / 60;
const COLUMNS = 40;
const ROWS = 40;
const CENTRE = 20 * (COLUMNS + 1) + 20;
const UP = new THREE.Vector3(0, 0, 1);
// Outward room of tissue that bounces with `bounce`: maxBulge plus a little.
const outwardRoom = bounce => 0.004 + 0.002 * bounce;

function makePatch(centerX, facingZ = 1) {
  const geometry = new THREE.PlaneGeometry(1, 1, COLUMNS, ROWS);
  if (facingZ < 0) geometry.scale(1, 1, -1);
  geometry.translate(centerX, 0, facingZ < 0 ? -0.02 : 0);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.name = 'Patch ' + centerX + ' facing ' + facingZ;
  return mesh;
}

function run(skin, seconds) {
  for (let t = 0; t < seconds - 1e-9; t += STEP) skin.step(STEP);
}

function maximumDepth(skin, mesh) {
  let deepest = 0;
  for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
    deepest = Math.max(deepest, skin.depthAt(mesh, i));
  }
  return deepest;
}

/**
 * Press at `point` for `hold` seconds, let go, and describe how the tissue
 * under the fingertip moves afterwards: how far it springs back out past the
 * rest shape (`rebound`), how often it crosses the rest shape (`crossings`),
 * how wide the dent was (`width`), how long it stays visibly moving and when
 * the whole skin is asleep again.
 */
function releaseFrom(skin, mesh, index, point, normal, hold = 1.2, after = 5) {
  const id = skin.beginPress(point, normal);
  let held = 0;
  for (let t = 0; t < hold; t += STEP) {
    skin.step(STEP);
    held = skin.depthAt(mesh, index);
  }
  // How wide the dent is: vertices dented by more than a tenth of its depth.
  let width = 0;
  for (const part of skin.meshes) {
    for (let i = 0; i < part.geometry.getAttribute('position').count; i++) {
      if (skin.depthAt(part, i) > held * 0.1) width++;
    }
  }
  skin.endPress(id);
  let rebound = 0;
  let crossings = 0;
  let previous = Math.sign(held);
  let visible = 0;
  let settled = null;
  for (let t = 0; t < after; t += STEP) {
    skin.step(STEP);
    const depth = skin.depthAt(mesh, index);
    rebound = Math.max(rebound, -depth);
    const sign = Math.sign(depth);
    if (sign !== 0 && sign !== previous) {
      crossings++;
      previous = sign;
    }
    if (Math.abs(depth) > 0.001) visible = t;
    if (settled === null && skin.metrics.awakeVertexCount === 0) settled = t;
  }
  return {held, width, rebound, crossings, visible, settled};
}

/** Vertex closest to a point in the XZ plane. */
function vertexNearXZ(mesh, x, z) {
  const position = mesh.geometry.getAttribute('position');
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < position.count; i++) {
    const distance = Math.hypot(position.getX(i) - x, position.getZ(i) - z);
    if (distance < bestDistance) { bestDistance = distance; best = i; }
  }
  return best;
}

/** Vertex closest to a point in the XY plane. */
function vertexNearXY(mesh, x, y) {
  const position = mesh.geometry.getAttribute('position');
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < position.count; i++) {
    const distance = Math.hypot(position.getX(i) - x, position.getY(i) - y);
    if (distance < bestDistance) { bestDistance = distance; best = i; }
  }
  return best;
}

/** Vertex of a standing sheet closest to height `z` on its centre line. */
function vertexNear(mesh, z) {
  const position = mesh.geometry.getAttribute('position');
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < position.count; i++) {
    const distance = Math.abs(position.getZ(i) - z) + Math.abs(position.getX(i));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

const front = makePatch(-0.5);
const back = makePatch(0.5);
const restPositions = front.geometry.getAttribute('position').array.slice();
const restNormals = front.geometry.getAttribute('normal').array.slice();
const tissue = softSkinTissue(55);

// --- Nonlinear tissue resistance -----------------------------------------------
assert.equal(nonlinearResistanceScale(0, 0.05), 1, 'The spring is linear at rest');
assert.ok(nonlinearResistanceScale((0.025) ** 2, 0.05) > 1,
  'Restoring stiffness increases as tissue deforms');
assert.ok(nonlinearResistanceScale((0.05) ** 2, 0.05) > nonlinearResistanceScale((0.025) ** 2, 0.05),
  'Resistance grows progressively with deformation');
assert.ok(Math.abs(nonlinearResistanceScale((0.05) ** 2, 0.05) - 2.5) < 1e-12,
  'At maximum dent, cubic hardening adds 1.5x the linear restoring force');
assert.equal(nonlinearResistanceScale((0.2) ** 2, 0.05), 7,
  'The nonlinear factor is bounded for extreme displacement');

// --- Construction -------------------------------------------------------------
const skin = createSoftSkin({THREE, meshes: [front, back], firmness: 55, regionOf: () => 'abdomen'});
const vertexCount = 2 * (COLUMNS + 1) * (ROWS + 1);
assert.equal(skin.metrics.vertexCount, vertexCount);
assert.equal(skin.metrics.stitchCount, ROWS + 1, 'Each shared seam vertex pair becomes one stitch');
assert.equal(skin.metrics.awakeVertexCount, 0, 'Freshly built skin is asleep');
assert.deepEqual([...front.geometry.getAttribute('position').array], [...restPositions],
  'Building the soft skin must not move the fitting surface');
assert.deepEqual([...front.geometry.getAttribute('normal').array], [...restNormals],
  'Building the soft skin must not touch the stitched normals');
assert.ok(Math.abs(tissue.softness - 0.45) < 1e-12);
assert.ok(Math.abs(tissue.stiffnessScale - 1) < 1e-12 && Math.abs(tissue.depthScale - 1) < 1e-12,
  'The default firmness leaves every part as listed in SKIN_TISSUE');
assert.ok(softSkinTissue(100).stiffnessScale > softSkinTissue(0).stiffnessScale, 'Firmer tissue pushes back harder');
assert.ok(softSkinTissue(100).depthScale < softSkinTissue(0).depthScale, 'Firmer tissue dents less');
assert.equal(skin.regions.abdomen, vertexCount, 'regionOf names the tissue of every vertex');

// --- Press across a mesh seam -------------------------------------------------
const seamFront = 20 * (COLUMNS + 1) + COLUMNS;
const seamBack = 20 * (COLUMNS + 1);
const press = skin.beginPress(new THREE.Vector3(0, 0, 0), UP);
assert.ok(press > 0, 'A press on the skin should start');
run(skin, 1);
const seamDepth = skin.depthAt(front, seamFront);
assert.ok(seamDepth > 0.01 && seamDepth < 0.05, 'The pressed seam should dent, but not past the depth limit: ' + seamDepth);
assert.ok(Math.abs(seamDepth - skin.depthAt(back, seamBack)) < 1e-3,
  'Both sides of the seam must dent together so the skins do not separate');
assert.ok(skin.metrics.awakeVertexCount > 20 && skin.metrics.awakeVertexCount < vertexCount / 2,
  'A press wakes a local region, not the whole skin: ' + skin.metrics.awakeVertexCount);
assert.equal(skin.displacementAt(front, 0).length(), 0, 'A far corner must stay untouched');
assert.equal(skin.displacementAt(back, vertexCount / 2 - 1).length(), 0, 'The other far corner must stay untouched');

let rim = 0;
let maximumDepthOverall = 0;
const normal = front.geometry.getAttribute('normal');
const position = front.geometry.getAttribute('position');
for (let i = 0; i < position.count; i++) {
  const depth = skin.depthAt(front, i);
  maximumDepthOverall = Math.max(maximumDepthOverall, depth);
  if (depth < 0) rim = Math.max(rim, -depth);
  assert.ok([position.getX(i), position.getY(i), position.getZ(i)].every(Number.isFinite), 'Positions must stay finite');
  assert.ok(Math.abs(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) - 1) < 1e-5,
    'Tilted normals must stay unit length');
}
assert.ok(rim > 1e-5 && rim <= outwardRoom(SKIN_TISSUE.abdomen.bounce) + 1e-6,
  'Tissue around the dent bulges slightly outward: ' + rim);
assert.ok(maximumDepthOverall <= 0.05 + 1e-6, 'The dent bottoms out at maxDepth');

assert.ok(Math.abs(normal.getX(seamFront)) > 1e-4 || Math.abs(normal.getY(seamFront)) > 1e-4,
  'The dent wall should tilt the shading normal away from the rest normal');

// --- Shear while dragging, then release ---------------------------------------
skin.movePress(press, new THREE.Vector3(0.25, 0.1, 0), UP);
run(skin, 0.05);
let sideways = 0;
for (const mesh of [front, back]) {
  for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
    const moved = skin.displacementAt(mesh, i);
    sideways = Math.max(sideways, Math.hypot(moved.x, moved.y));
  }
}
assert.ok(sideways > 1e-4, 'A dragged press shears the tissue sideways');
assert.equal(skin.metrics.pressCount, 1);
skin.endPress(press);
assert.equal(skin.endPress(press), false, 'A press can only be released once');
run(skin, 4);
assert.equal(skin.metrics.awakeVertexCount, 0, 'Released skin settles back to sleep');
assert.deepEqual([...front.geometry.getAttribute('position').array], [...restPositions],
  'Settled skin is bit-identical to the fitting surface');
assert.deepEqual([...front.geometry.getAttribute('normal').array], [...restNormals],
  'Settled skin restores the original normals exactly');
assert.equal(skin.metrics.maxDisplacement, 0);

// --- Depth and bulge limits under an extreme load ------------------------------
skin.setFirmness(0);
const hard = skin.beginPress(new THREE.Vector3(-0.5, 0, 0), UP, {strength: 1});
for (let i = 0; i < 240; i++) {
  skin.step(STEP);
  const depth = maximumDepth(skin, front);
  assert.ok(depth <= 0.05 + 1e-6, 'Depth limit holds at every step: ' + depth);
}
skin.endPress(hard);
run(skin, 5);
assert.equal(skin.metrics.awakeVertexCount, 0);

// --- A hit on the dented surface keeps the dent depth --------------------------
skin.setFirmness(55);
const centre = 20 * (COLUMNS + 1) + 20;
const onSurface = skin.beginPress(new THREE.Vector3(-0.5, 0, 0), UP);
run(skin, 1);
const surfaceDepth = skin.depthAt(front, centre);
skin.endPress(onSurface);
run(skin, 4);
// A ray hit on a dented skin lands below the rest shape.
const sunk = skin.beginPress(new THREE.Vector3(-0.5, 0, -0.02), UP);
run(skin, 1);
assert.ok(Math.abs(skin.depthAt(front, centre) - surfaceDepth) < 1e-6,
  'A press started below the surface measures its dent from the rest shape');
skin.endPress(sunk);
run(skin, 4);
assert.equal(skin.metrics.awakeVertexCount, 0);

// --- Firmness changes the tissue response ---------------------------------------
// The slider moves every part together: firmer skin gives less and comes to
// rest sooner. How widely a part yields is set by its own elasticity.
const byFirmness = {};
for (const firmness of [5, 95]) {
  skin.setFirmness(firmness);
  byFirmness[firmness] = releaseFrom(skin, front, 20 * (COLUMNS + 1) + 20, new THREE.Vector3(-0.5, 0, 0), UP, 1.5);
  run(skin, 1);
}
const depths = Object.fromEntries(Object.entries(byFirmness).map(([firmness, motion]) => [firmness, motion.held]));
assert.ok(byFirmness[5].held > byFirmness[95].held * 1.5, 'Softer tissue dents deeper: ' + JSON.stringify(depths));
assert.ok(byFirmness[95].settled < byFirmness[5].settled, 'Firmer tissue comes to rest sooner: '
  + byFirmness[95].settled + ' vs ' + byFirmness[5].settled);

// --- Facing: the back of a thin part does not dent -----------------------------
const reversed = makePatch(0, -1);
const facing = createSoftSkin({THREE, meshes: [front, reversed], regionOf: () => 'abdomen'});
const frontId = facing.beginPress(new THREE.Vector3(-0.5, 0, 0), UP);
run(facing, 1);
assert.ok(facing.depthAt(front, 20 * (COLUMNS + 1) + 20) > 0.01);
let reversedMotion = 0;
for (let i = 0; i < reversed.geometry.getAttribute('position').count; i++) {
  reversedMotion = Math.max(reversedMotion, facing.displacementAt(reversed, i).length());
}
assert.equal(reversedMotion, 0, 'Tissue facing away from the load must stay at rest');
facing.endPress(frontId);
facing.reset();
assert.equal(facing.metrics.awakeVertexCount, 0);

// --- One-shot region loads (garment contact) -----------------------------------
let touched = 0;
for (let i = 0; i < 60; i++) {
  facing.clearLoads();
  touched = facing.addLoad(new THREE.Vector3(-0.5, 0, 0), 0.03, 0.12, UP);
  facing.step(STEP);
}
assert.ok(touched > 0, 'A region load should reach skin vertices');
assert.ok(facing.depthAt(front, 20 * (COLUMNS + 1) + 20) > 0.005, 'A load dents the skin it is applied to');
assert.equal(facing.addLoad(new THREE.Vector3(5, 5, 0), 0.03, 0.1, UP), 0,
  'A load away from the skin touches nothing');
// Overlapping garment contacts keep the deepest push instead of adding up.
const loadDepths = {};
for (const [name, count] of [['single', 1], ['overlap', 6]]) {
  for (let i = 0; i < 60; i++) {
    facing.clearLoads();
    for (let k = 0; k < count; k++) {
      facing.addLoad(new THREE.Vector3(-0.5 + k * 0.008, 0, 0), 0.02, 0.12, UP);
    }
    facing.step(STEP);
  }
  loadDepths[name] = facing.depthAt(front, 20 * (COLUMNS + 1) + 20);
}
assert.ok(loadDepths.overlap < loadDepths.single * 1.05,
  'Overlapping loads must not add up: ' + JSON.stringify(loadDepths));
facing.clearLoads();
run(facing, 5);
assert.equal(facing.metrics.awakeVertexCount, 0, 'Skin recovers once garment loads stop');

// --- Per-vertex loads (legwear pressure) ----------------------------------------
const inward = new Float32Array(front.geometry.getAttribute('position').count);
inward[12] = 0.02;
inward[13] = 0.01;
facing.clearLoads();
assert.equal(facing.addVertexLoad(front, inward, {gap: 0.006}), 2, 'Both pushed vertices take a load');
facing.step(STEP);
run(facing, 1);
assert.ok(facing.depthAt(front, 12) > 0.01 && facing.depthAt(front, 12) <= 0.05, 'Legwear pressure dents the skin');
assert.ok(facing.depthAt(front, 13) > 0, 'A shallower push still dents');
assert.ok(facing.depthAt(front, 14) < facing.depthAt(front, 13), 'Untouched vertices stay nearly still');
facing.clearLoads();
run(facing, 5);
assert.equal(facing.metrics.awakeVertexCount, 0);
inward.fill(0);
inward[3] = 0.004;
facing.clearLoads();
assert.equal(facing.addVertexLoad(front, inward, {gap: 0.006}), 0, 'A push inside the garment gap is ignored');
assert.throws(() => facing.addVertexLoad(new THREE.Mesh(new THREE.BufferGeometry(), undefined), inward),
  'Vertex loads need a registered skin mesh');

// --- Each body part yields and jiggles on its own -------------------------------
// The same press and release on skin made of one tissue, part by part.
const jiggle = {};
for (const region of Object.keys(SKIN_TISSUE)) {
  const patch = makePatch(0);
  const part = createSoftSkin({THREE, meshes: [patch], regionOf: () => region});
  jiggle[region] = releaseFrom(part, patch, CENTRE, new THREE.Vector3(0, 0, 0), UP);
  part.dispose();
}
const belly = jiggle.abdomen;
assert.ok(belly.held > 0.015 && belly.held < 0.035, 'The abdomen gives about two centimetres: ' + belly.held);
assert.ok(belly.rebound > belly.held * 0.1, 'The abdomen springs back out past its rest shape: ' + belly.rebound);
assert.ok(belly.crossings >= 4, 'The abdomen keeps wobbling after the press: ' + belly.crossings);
assert.ok(belly.settled !== null && belly.settled > 0.5, 'The wobble fades out and the skin sleeps again: ' + belly.settled);
for (const region of ['bust', 'hips', 'thigh']) {
  assert.ok(jiggle[region].rebound > jiggle[region].held * 0.1, region + ' springs back out past its rest shape');
  assert.ok(jiggle[region].crossings >= 3, region + ' wobbles after the press: ' + jiggle[region].crossings);
  assert.ok(jiggle[region].held < belly.held, region + ' gives less than the abdomen');
}
for (const region of ['knee', 'ankle', 'foot']) {
  assert.ok(jiggle[region].held < belly.held / 4, region + ' barely dents: ' + jiggle[region].held);
  assert.ok(jiggle[region].settled < belly.settled / 2, region + ' settles far sooner than the abdomen');
  assert.ok(jiggle[region].crossings <= 3, region + ' does not keep wobbling: ' + jiggle[region].crossings);
}
assert.ok(jiggle.back.held < belly.held / 2, 'The back is firmer than the abdomen: ' + jiggle.back.held);
assert.ok(jiggle.back.settled < belly.settled / 2, 'The back settles far sooner than the abdomen');
assert.ok(jiggle.bust.visible > jiggle.thigh.visible, 'The bust keeps moving longer than the thigh');
assert.ok(jiggle.calf.held > jiggle.ankle.held * 1.5, 'The calf is softer than the ankle');

// --- Body parts are found from the skin and the rig ----------------------------
// A standing sheet laid out like the body: the sole at z = -3.3, knees at
// -2.07, ankles at -3.2, waistband 0.1 above the pelvis and shoulders at 0.7.
const JOINTS = {
  Pelvis: [0, 0, 0],
  'Left knee': [0.4, 0, -2.07],
  'Right knee': [-0.4, 0, -2.07],
  'Left ankle': [0.4, 0, -3.2],
  'Right ankle': [-0.4, 0, -3.2]
};
const rig = {jointRegistry: new Map(Object.entries(JOINTS).map(([name, placement]) => {
  const pivot = new THREE.Object3D();
  pivot.position.set(...placement);
  return [name, {pivot}];
}))};

function makeBodySheet(facing) {
  const geometry = new THREE.PlaneGeometry(1, 4, COLUMNS, ROWS * 4);
  if (facing === 'front') geometry.rotateX(-Math.PI / 2);
  else if (facing === 'back') {
    geometry.rotateX(Math.PI / 2);
    geometry.translate(0, -0.02, 0);
  } else {
    geometry.rotateY(Math.PI / 2);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0.5, 0, 0);
  }
  geometry.translate(0, 0, -1.3);
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
}

const bodyFront = makeBodySheet('front');
const bodyBack = makeBodySheet('back');
const bodySide = makeBodySheet('side');
const body = createSoftSkin({THREE, meshes: [bodyFront, bodyBack, bodySide], rig});
const partAt = (mesh, z) => body.regionAt(mesh, vertexNear(mesh, z));
assert.equal(partAt(bodyFront, -3.3), 'foot');
assert.equal(partAt(bodyFront, -3.1), 'ankle');
assert.equal(partAt(bodyFront, -2.5), 'calf');
assert.equal(partAt(bodyFront, -2.07), 'knee');
assert.equal(partAt(bodyFront, -1.5), 'thigh');
assert.equal(partAt(bodyFront, -0.5), 'thigh');
assert.equal(partAt(bodyFront, 0.115), 'waist');
assert.equal(partAt(bodyFront, 0.3), 'abdomen');
assert.equal(partAt(bodyFront, 0.45), 'bust');
assert.equal(partAt(bodyFront, 0.625), 'chest');
assert.equal(partAt(bodyBack, -0.5), 'hips');
assert.equal(partAt(bodyBack, -1.5), 'thigh');
assert.equal(partAt(bodyBack, 0.115), 'hips');
assert.equal(partAt(bodyBack, 0.3), 'back');
assert.equal(partAt(bodyBack, 0.45), 'back');
assert.equal(partAt(bodySide, 0.45), 'waist', 'The side of the torso is neither abdomen nor back');
assert.equal(Object.values(body.regions).reduce((sum, count) => sum + count, 0), body.metrics.vertexCount,
  'Every vertex belongs to a body part');
for (const name of Object.keys(body.regions)) assert.ok(name in SKIN_TISSUE, 'Unknown part ' + name);

// --- Landmark-driven arm tissue -----------------------------------------------
const armGeometry = new THREE.PlaneGeometry(1.1, 0.2, 110, 20);
armGeometry.translate(0.55, 0, 0);
armGeometry.userData.bodySurface = {
  kind: 'upper-body',
  armStart: 0,
  landmarks: {
    shoulderOrigin: [0, 0, 0],
    armAxis: [1, 0, 0],
    elbow: [0.5, 0, 0],
    wrist: [1.05, 0, 0]
  }
};
const armMesh = new THREE.Mesh(armGeometry, new THREE.MeshBasicMaterial());
const armSkin = createSoftSkin({THREE, meshes: [armMesh]});
const armPartAt = x => armSkin.regionAt(armMesh, vertexNearXY(armMesh, x, 0));
assert.equal(armPartAt(0.03), 'shoulder');
assert.equal(armPartAt(0.28), 'upperArm');
assert.equal(armPartAt(0.5), 'elbow');
assert.equal(armPartAt(0.8), 'forearm');
assert.equal(armPartAt(1.07), 'wrist');
const shoulderTissue = armSkin.tissueAt(armMesh, vertexNearXY(armMesh, 0.03, 0));
const upperArmTissue = armSkin.tissueAt(armMesh, vertexNearXY(armMesh, 0.28, 0));
const elbowTissue = armSkin.tissueAt(armMesh, vertexNearXY(armMesh, 0.5, 0));
const forearmTissue = armSkin.tissueAt(armMesh, vertexNearXY(armMesh, 0.8, 0));
const wristTissue = armSkin.tissueAt(armMesh, vertexNearXY(armMesh, 1.07, 0));
assert.ok(upperArmTissue.stiffness < forearmTissue.stiffness
  && forearmTissue.stiffness < wristTissue.stiffness,
'The forearm and wrist are firmer than the upper arm: ' + JSON.stringify({
  shoulder: shoulderTissue.stiffness,
  upperArm: upperArmTissue.stiffness,
  forearm: forearmTissue.stiffness,
  wrist: wristTissue.stiffness
}));
assert.ok(shoulderTissue.stiffness > upperArmTissue.stiffness,
  'The shoulder girdle is firmer than the upper arm.');
assert.ok(elbowTissue.stiffness > upperArmTissue.stiffness,
  'The elbow region is mechanically firmer than the upper arm.');
for (const value of Object.values(wristTissue)) assert.ok(value >= 0 && value <= 1);
assert.throws(() => armSkin.tissueAt(armMesh, armMesh.geometry.getAttribute('position').count), /outside/);
assert.throws(() => armSkin.tissueAt(new THREE.Mesh(new THREE.BufferGeometry()), 0), /registered/);
armSkin.dispose();

// --- Shoulder and neck tissue on the trunk ------------------------------------
const upperTrunkGeometry = new THREE.PlaneGeometry(1.2, 1, 60, 50);
upperTrunkGeometry.rotateX(-Math.PI / 2);
upperTrunkGeometry.translate(0, 0, 0.8);
upperTrunkGeometry.userData.bodySurface = {
  kind: 'upper-body',
  armStart: upperTrunkGeometry.getAttribute('position').count,
  stature: 1.7,
  floorZ: -0.6,
  landmarks: {
    shoulderOrigin: [0.34, 0, 0.78],
    armAxis: [0.2, 0, -0.98],
    elbow: [0.45, 0, 0.28],
    wrist: [0.58, 0, -0.38]
  }
};
const upperTrunk = new THREE.Mesh(upperTrunkGeometry, new THREE.MeshBasicMaterial());
const upperTrunkSkin = createSoftSkin({THREE, meshes: [upperTrunk]});
assert.equal(upperTrunkSkin.regionAt(upperTrunk, vertexNearXZ(upperTrunk, 0.3, 0.78)), 'shoulder');
assert.equal(upperTrunkSkin.regionAt(upperTrunk, vertexNearXZ(upperTrunk, 0, 1.05)), 'neck');
const neckCap = makePatch(0);
neckCap.geometry.userData.bodySurface = {kind: 'neck-cap'};
const capMesh = new THREE.Mesh(neckCap.geometry, new THREE.MeshBasicMaterial());
const neckSkin = createSoftSkin({THREE, meshes: [capMesh]});
assert.equal(neckSkin.regionAt(capMesh, 0), 'neck');
upperTrunkSkin.dispose();
neckSkin.dispose();

// A foot asset is foot tissue whatever its height.
const footAsset = makePatch(0);
footAsset.userData.bodySurface = {kind: 'provided-foot-asset'};
const withFoot = createSoftSkin({THREE, meshes: [footAsset], rig});
assert.equal(withFoot.regionAt(footAsset, 0), 'foot');
// Without a rig the joint heights are estimated; every vertex still gets a part.
const noRig = createSoftSkin({THREE, meshes: [makeBodySheet('front')]});
assert.equal(Object.values(noRig.regions).reduce((sum, count) => sum + count, 0), noRig.metrics.vertexCount);
assert.equal(noRig.regionAt(noRig.meshes[0], vertexNear(noRig.meshes[0], -3.3)), 'foot');
withFoot.dispose();
noRig.dispose();

// Pressing the classified body: the belly gives and jiggles, the knee does not.
const forward = new THREE.Vector3(0, 1, 0);
const bellyOnBody = releaseFrom(body, bodyFront, vertexNear(bodyFront, 0.3), new THREE.Vector3(0, 0, 0.3), forward);
const kneeOnBody = releaseFrom(body, bodyFront, vertexNear(bodyFront, -2.07), new THREE.Vector3(0, 0, -2.07), forward);
assert.ok(bellyOnBody.held > kneeOnBody.held * 3, 'The belly gives far more than the knee: '
  + bellyOnBody.held + ' vs ' + kneeOnBody.held);
assert.ok(bellyOnBody.crossings >= 3 && bellyOnBody.settled > 0.5, 'The belly jiggles after the press');
assert.ok(kneeOnBody.crossings <= 3 && kneeOnBody.settled < bellyOnBody.settled / 2, 'The knee settles at once');
assert.ok(bellyOnBody.width > kneeOnBody.width * 1.3, 'The belly spreads the load wider than the knee: '
  + bellyOnBody.width + ' vs ' + kneeOnBody.width);

// One part can be re-tuned on its own; the others keep their tissue.
body.setTissue('knee', {elasticity: 0.95, stiffness: 0.2, bounce: 0.8});
const softKnee = releaseFrom(body, bodyFront, vertexNear(bodyFront, -2.07), new THREE.Vector3(0, 0, -2.07), forward);
assert.ok(softKnee.held > kneeOnBody.held * 3 && softKnee.crossings >= 3, 'A knee given abdomen tissue jiggles like one');
body.setTissue('knee', SKIN_TISSUE.knee);
const firmKnee = releaseFrom(body, bodyFront, vertexNear(bodyFront, -2.07), new THREE.Vector3(0, 0, -2.07), forward);
assert.ok(Math.abs(firmKnee.held - kneeOnBody.held) < 1e-6, 'Restoring the scales restores the response');
assert.throws(() => body.setTissue('unknown', {stiffness: 1}), /Unknown skin tissue region/);
assert.throws(() => body.setTissue('knee', {elasticity: 1.5}), /0\.\.1/);
assert.throws(() => body.setTissue('knee', {bounce: -0.1}), /0\.\.1/);
assert.throws(() => body.setTissue('knee', {stiffness: 'firm'}), /0\.\.1/);
// Bounce alone changes the wobble after a press, not how far the knee gives.
body.setTissue('knee', {bounce: 0.9});
const bouncyKnee = releaseFrom(body, bodyFront, vertexNear(bodyFront, -2.07), new THREE.Vector3(0, 0, -2.07), forward);
assert.ok(Math.abs(bouncyKnee.held - kneeOnBody.held) < kneeOnBody.held * 0.1, 'Bounce leaves the dent as it was');
assert.ok(bouncyKnee.crossings > kneeOnBody.crossings || bouncyKnee.visible > kneeOnBody.visible,
  'A bouncier knee wobbles for longer');
body.setTissue('knee', SKIN_TISSUE.knee);

// The global elasticity multiplier scales every region proportionally,
// keeps the relative regional differences, and does not compound on updates.
{
  const bellyIndex = vertexNear(bodyFront, 0.3);
  const kneeIndex = vertexNear(bodyFront, -2.07);
  const bellyBase = body.tissueAt(bodyFront, bellyIndex).elasticity;
  const kneeBase = body.tissueAt(bodyFront, kneeIndex).elasticity;
  assert.ok(bellyBase > kneeBase, 'The belly starts more yielding than the knee');
  assert.equal(body.metrics.elasticityMultiplier, 1);
  assert.equal(body.setElasticityMultiplier(1.5), 1.5);
  const bellyScaled = body.tissueAt(bodyFront, bellyIndex).elasticity;
  const kneeScaled = body.tissueAt(bodyFront, kneeIndex).elasticity;
  assert.ok(Math.abs(bellyScaled - Math.min(1, bellyBase * 1.5)) < 1e-5);
  assert.ok(Math.abs(kneeScaled - Math.min(1, kneeBase * 1.5)) < 1e-5);
  assert.ok(bellyScaled > kneeScaled, 'Regional softness differences survive the global multiplier');
  body.setElasticityMultiplier(1);
  assert.ok(Math.abs(body.tissueAt(bodyFront, bellyIndex).elasticity - bellyBase) < 1e-5,
    'Returning to 100% restores the original regional values without compounding');
  assert.equal(body.setElasticityMultiplier(9), 2, 'The global multiplier stays within its stable range');
  body.setElasticityMultiplier(1);
}

// The firmness slider moves every part together but keeps them apart.
body.setFirmness(95);
const firmBelly = releaseFrom(body, bodyFront, vertexNear(bodyFront, 0.3), new THREE.Vector3(0, 0, 0.3), forward);
const firmKnee2 = releaseFrom(body, bodyFront, vertexNear(bodyFront, -2.07), new THREE.Vector3(0, 0, -2.07), forward);
assert.ok(firmBelly.held < bellyOnBody.held * 0.8, 'Firmer skin dents less: ' + firmBelly.held);
assert.ok(firmBelly.held > firmKnee2.held * 2, 'The belly still gives more than the knee');
body.dispose();

// --- Stability under random interaction -----------------------------------------
let seed = 7;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const active = [];
for (let i = 0; i < 900; i++) {
  if (active.length < 3 && random() < 0.08) {
    active.push(facing.beginPress(new THREE.Vector3(random() - 0.5, random() - 0.5, 0), UP,
      {strength: 0.2 + random(), radiusScale: 0.5 + random()}));
  }
  for (const id of active) {
    if (random() < 0.3) facing.movePress(id, new THREE.Vector3((random() - 0.5) * 2, (random() - 0.5) * 2, 0));
  }
  facing.clearLoads();
  if (random() < 0.2) facing.addLoad(new THREE.Vector3(random() - 0.5, random() - 0.5, 0), random() * 0.08);
  facing.step(random() < 0.1 ? 0.2 : STEP);
  if (i % 37 === 0) {
    while (active.length) facing.endPress(active.pop());
  }
  const values = [front, reversed].flatMap(mesh => [...mesh.geometry.getAttribute('position').array]);
  assert.ok(values.every(Number.isFinite), 'Positions stay finite under random interaction (step ' + i + ')');
  assert.ok(facing.metrics.maxDisplacement < 0.2, 'Displacement stays bounded (step ' + i + '): ' + facing.metrics.maxDisplacement);
}
while (active.length) facing.endPress(active.pop());
facing.clearLoads();
run(facing, 6);
assert.equal(facing.metrics.awakeVertexCount, 0, 'Skin settles after random interaction');

// --- Reset, step after dispose, and invalid input -------------------------------
const id = facing.beginPress(new THREE.Vector3(0.5, 0, 0), new THREE.Vector3(0, 0, -1));
run(facing, 0.5);
assert.ok(facing.metrics.awakeVertexCount > 0);
facing.reset();
assert.equal(facing.metrics.awakeVertexCount, 0);
assert.equal(facing.endPress(id), false, 'Reset releases every press');
assert.deepEqual([...front.geometry.getAttribute('position').array], [...restPositions]);
facing.dispose();
facing.step(STEP);
assert.equal(facing.beginPress(new THREE.Vector3(0, 0, 0), UP), -1,
  'A disposed soft skin ignores new presses');
assert.throws(() => createSoftSkin({THREE, meshes: []}), /at least one/);
const loose = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
loose.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
assert.throws(() => createSoftSkin({THREE, meshes: [loose]}), /indexed/);
assert.throws(() => createSoftSkin({THREE, meshes: [front], maxDepth: 0}), /positive/);
assert.throws(() => createSoftSkin({THREE, meshes: [front], regionOf: () => 'unknown'}), /Unknown skin tissue region/);
skin.dispose();

// --- A full-size skin mesh builds its adjacency in place -------------------------
// ~97k triangles: more edges than an argument spread can carry.
const dense = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 220, 220), new THREE.MeshBasicMaterial());
const large = createSoftSkin({THREE, meshes: [dense]});
assert.equal(large.metrics.vertexCount, 221 * 221);
assert.ok(large.metrics.linkCount > 140000, 'A full-size skin mesh should build every edge: ' + large.metrics.linkCount);
const densePress = large.beginPress(new THREE.Vector3(0, 0, 0), UP);
run(large, 0.5);
assert.ok(large.metrics.awakeVertexCount > 10 && large.metrics.maxDisplacement > 0.001, 'A press works on a full-size mesh');
large.endPress(densePress);
large.dispose();

console.log('Soft-body skin tests passed.');
console.log(JSON.stringify({
  vertices: vertexCount,
  stitches: skin.metrics.stitchCount,
  seamDepth: Number(seamDepth.toFixed(4)),
  rimBulge: Number(rim.toFixed(5)),
  depthsByFirmness: depths,
  settledByFirmness: Object.fromEntries(Object.entries(byFirmness).map(([firmness, motion]) => [firmness, motion.settled])),
  jiggle: Object.fromEntries(Object.entries(jiggle).map(([region, motion]) => [region, Object.fromEntries(
    Object.entries(motion).map(([key, value]) => [key, value === null ? null : Number(value.toFixed(3))]))])),
  bellyOnBody: Number(bellyOnBody.held.toFixed(4)),
  kneeOnBody: Number(kneeOnBody.held.toFixed(4))
}, null, 2));
