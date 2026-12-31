#!/usr/bin/env node
// Runs on the real upper body and stand-in leg tubes, so needs no body data.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {attachUpperBody, createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createHandRig} from '../src/fabric/hand-rig.js';
import {createJoints, JOINTS, MOTIONS} from '../src/fabric/joints.js';
import {GAIT_REFERENCE} from '../src/fabric/gait-reference.js';
import {createBodyOutline} from '../src/fabric/body-fit.js';
import {createFollowers} from '../src/fabric/follow.js';
import {createNearestVertexIndex} from '../src/fabric/spatial-index.js';

// Verify exact nearest-neighbour results, including duplicate-position ties,
// against a brute-force reference over a deterministic point cloud.
{
  const positions = new Float32Array(3 * 257);
  let seed = 0x12345678;
  for (let i = 0; i < 257; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    positions[i * 3] = (seed / 0x100000000) * 4 - 2;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    positions[i * 3 + 1] = (seed / 0x100000000) * 4 - 2;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    positions[i * 3 + 2] = (seed / 0x100000000) * 4 - 2;
  }
  positions.set([0, 0, 0, 0, 0, 0, 1, 0, 0], 0);
  const candidates = Array.from({length: 257}, (_, i) => i).filter(i => i % 3 !== 1);
  const spatial = createNearestVertexIndex(positions, candidates);
  for (const point of [[0, 0, 0], [1.2, -0.5, 0.7], [-2, 1.5, -1]]) {
    for (const count of [1, 12, 40, 999]) {
      const expected = candidates.map((index, order) => {
        const dx = positions[index * 3] - point[0];
        const dy = positions[index * 3 + 1] - point[1];
        const dz = positions[index * 3 + 2] - point[2];
        return {index, distanceSquared: dx * dx + dy * dy + dz * dz, order};
      }).sort((a, b) => a.distanceSquared - b.distanceSquared || a.order - b.order)
        .slice(0, count);
      assert.deepEqual(spatial.nearest(...point, count), expected.map(({index, distanceSquared}) =>
        ({index, distanceSquared})), 'kd-tree agrees with brute-force nearest neighbours');
    }
  }
}

const bodyGroup = new THREE.Group();
const leg = side => new THREE.CylinderGeometry(0.3, 0.15, 2.4, 40, 80, true)
  .rotateX(Math.PI / 2).translate(side * 0.42, 0.02, -2);
const meshes = [createUpperBodyGeometry({THREE}), leg(-1), leg(1)].map(g => new THREE.Mesh(g));
const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12));
head.position.set(0, 0, 3.0);
bodyGroup.add(...meshes, head);
const before = meshes.map(m => m.geometry.getAttribute('position').array.slice());
const joints = createJoints({THREE, bodyGroup, meshes, head});
const jointSetup = joints.report().timings;
assert.ok(Number.isFinite(jointSetup?.totalMs) && jointSetup.totalMs >= 0,
  'joint setup reports its total duration');
assert.ok(jointSetup.phases.length >= 8
  && jointSetup.phases.every(phase => phase.name && Number.isFinite(phase.durationMs) && phase.durationMs >= 0),
'joint setup reports finite durations for its preprocessing phases');
// Node regression: exercise GPU-mode scheduling and CPU picking mirrors without
// requiring a native WebGL context. Real shader compilation is tested separately.
joints.renderer = {
  extensions: {has: name => name === 'EXT_color_buffer_float'},
  getRenderTarget: () => null,
  setRenderTarget: () => {},
  render: () => {},
  readRenderTargetPixels: (_target, _x, _y, _width, _height, pixels) => pixels.fill(0)
};
const headRestMatrix = head.matrix.clone();

let time = 0;
const run = pose => { joints.setPose(pose); for (let i = 0; i < 6; i++) joints.update(time += 1 / 60); };
const bounds = i => new THREE.Box3().setFromBufferAttribute(joints.meshes[i].geometry.getAttribute('position'));

const s = joints.skeleton, height = name => (s[name].position.z + 4.54) / 7.68;
assert.ok(Math.abs(height('rightKnee') - 0.285) < 1e-6 && Math.abs(height('rightAnkle') - 0.045) < 1e-6);
// The shoulder-girdle overlay includes the clavicle, AC articulation and scapula on both sides.
for (const side of ['left', 'right']) {
  for (const part of ['Sternoclavicular', 'ClavicleMid', 'Acromioclavicular',
    'Acromion', 'Shoulder', 'Coracoid', 'ScapularSpine', 'MedialBorder', 'InferiorAngle']) {
    assert.ok(s[side + part], 'skeleton includes ' + side + part);
  }
}
const girdleRest = joints.posedSkeleton();
joints.setPose({rightShoulder: 80});
const girdleRaised = joints.posedSkeleton();
assert.ok(girdleRaised.rightInferiorAngle.distanceTo(girdleRest.rightInferiorAngle) > 0.1,
  'right scapula follows humeral elevation');
assert.ok(girdleRaised.rightAcromioclavicular.z > girdleRest.rightAcromioclavicular.z,
  'right clavicle elevates with arm motion');
assert.ok(girdleRaised.leftInferiorAngle.distanceTo(girdleRest.leftInferiorAngle) < 1e-10,
  'left scapula remains still when only right arm is raised');

// The same clavicle/scapula motion must reach the visible torso skin, not just
// the debug skeleton. It is applied on the original torso vertices in either
// generator-shape or fallback-bone mode.
const skinCoupling = joints.report().shoulderGirdleSkin;
assert.equal(skinCoupling?.mode, 'landmark-coupled');
assert.ok(skinCoupling.anteriorVertices > 20, 'clavicle patch reaches anterior skin');
assert.ok(skinCoupling.posteriorVertices > 20, 'scapula patch reaches posterior skin');
const upperInfo = meshes[0].geometry.userData.bodySurface;
const upperPosition = meshes[0].geometry.getAttribute('position');
const skinPosition = joints.meshes[0].geometry.getAttribute('position');
const surfacePatch = (side, surface) => {
  const sign = side === 'left' ? -1 : 1, ids = [];
  for (let i = 0; i < upperInfo.armStart; i++) {
    const lateral = sign * upperPosition.getX(i) / upperInfo.stature;
    const height = (upperPosition.getZ(i) - upperInfo.floorZ) / upperInfo.stature;
    const depth = upperPosition.getY(i);
    const inHeight = surface === 'posterior'
      ? height > 0.69 && height < 0.82
      : height > 0.77 && height < 0.85;
    if (lateral > 0.04 && lateral < 0.13 && inHeight
        && (surface === 'posterior' ? depth < -0.02 : depth > 0.02)) ids.push(i);
  }
  return ids;
};
const skinRegions = {
  rightBack: surfacePatch('right', 'posterior'),
  leftBack: surfacePatch('left', 'posterior'),
  rightFront: surfacePatch('right', 'anterior'),
  leftFront: surfacePatch('left', 'anterior')
};
for (const [name, ids] of Object.entries(skinRegions)) {
  assert.ok(ids.length > 8, name + ' has enough torso samples (' + ids.length + ')');
}
const poseFrames = (next, count = 150) => {
  joints.setPose(next);
  for (let i = 0; i < count; i++) joints.update(time += 1 / 60);
};
poseFrames({rightShoulder: 0.001});
const skinRest = skinPosition.array.slice();
poseFrames({rightShoulder: 45});
const skinMid = skinPosition.array.slice();
poseFrames({rightShoulder: 90});
const skinRaised = skinPosition.array.slice();
const maximumTravel = (ids, target) => Math.max(...ids.map(i => {
  const o = i * 3;
  return Math.hypot(target[o] - skinRest[o],
    target[o + 1] - skinRest[o + 1], target[o + 2] - skinRest[o + 2]);
}));
const rightBackMidTravel = maximumTravel(skinRegions.rightBack, skinMid);
const rightBackTravel = maximumTravel(skinRegions.rightBack, skinRaised);
const leftBackTravel = maximumTravel(skinRegions.leftBack, skinRaised);
const rightFrontTravel = maximumTravel(skinRegions.rightFront, skinRaised);
const leftFrontTravel = maximumTravel(skinRegions.leftFront, skinRaised);
assert.ok(rightBackTravel > upperInfo.stature * 0.0005,
  'right scapular motion deforms the posterior skin: ' + rightBackTravel);
assert.ok(rightBackMidTravel > upperInfo.stature * 0.00015
  && rightBackMidTravel < rightBackTravel * 1.15,
'scapular skin deformation responds progressively from 45 to 90 degrees');
assert.ok(rightFrontTravel > upperInfo.stature * 0.0002,
  'right clavicle motion deforms the anterior skin: ' + rightFrontTravel);
assert.ok(leftBackTravel < rightBackTravel * 0.25,
  'raising the right arm leaves the left posterior skin independent');
assert.ok(leftFrontTravel < rightFrontTravel * 0.25,
  'raising the right arm leaves the left anterior skin independent');
console.log('shoulder-girdle skin: ok', {
  rightBackAt45: rightBackMidTravel,
  rightBackAt90: rightBackTravel,
  leftBackAt90: leftBackTravel,
  rightClavicleAt90: rightFrontTravel,
  leftClavicleAt90: leftFrontTravel,
  vertices: skinCoupling
});
poseFrames({});
const length = (p, a, b) => p[a].distanceTo(p[b]);
const rest = joints.posedSkeleton();
for (const side of ['left', 'right']) {
  assert.deepEqual(
    JOINTS.filter(joint => joint.name.startsWith(side + 'Shoulder')).map(joint => joint.name),
    [side + 'Shoulder', side + 'ShoulderSwing', side + 'ShoulderReach', side + 'ShoulderRotation'],
    side + ' exposes elevation, swing, horizontal plane and axial rotation controls'
  );
}
joints.setPose({rightShoulder: 80, rightElbow: 60, rightHip: 30, rightKnee: 70});
const posed = joints.posedSkeleton();
for (const [a, b] of [['rightShoulder', 'rightElbow'], ['rightElbow', 'rightWrist'],
  ['rightHip', 'rightKnee'], ['rightKnee', 'rightAnkle']]) {
  assert.ok(Math.abs(length(rest, a, b) - length(posed, a, b)) < 1e-6, 'bone length ' + a);
}
// Horizontal adduction moves a forward-reaching hand toward the midline on both sides.
joints.setPose({rightShoulderSwing: 65});
const rightForward = joints.posedSkeleton().rightWrist.clone();
joints.setPose({rightShoulderSwing: 65, rightShoulderReach: 60});
const rightAcross = joints.posedSkeleton().rightWrist.clone();
assert.ok(rightAcross.x < rightForward.x - 0.1,
  'right horizontal adduction moves the wrist medially');
joints.setPose({leftShoulderSwing: 65});
const leftForward = joints.posedSkeleton().leftWrist.clone();
joints.setPose({leftShoulderSwing: 65, leftShoulderReach: 60});
const leftAcross = joints.posedSkeleton().leftWrist.clone();
assert.ok(leftAcross.x > leftForward.x + 0.1,
  'left horizontal adduction moves the wrist medially');

// Plane selection must happen before forward swing. Otherwise the forward
// component is rotated across the torso and the two hands exchange sides.
joints.setPose({
  leftShoulder: 30, leftShoulderSwing: 25, leftShoulderReach: 75,
  leftShoulderRotation: 65, leftElbow: 60,
  rightShoulder: 30, rightShoulderSwing: 25, rightShoulderReach: 75,
  rightShoulderRotation: 65, rightElbow: 60
});
joints.update(time += 1 / 60);
const inwardPose = joints.posedSkeleton();
assert.ok(Math.abs(inwardPose.leftWrist.x + inwardPose.rightWrist.x) < 1e-5,
  'mirrored inward reach keeps left/right wrist positions symmetric in X');
assert.ok(Math.abs(inwardPose.leftWrist.y - inwardPose.rightWrist.y) < 1e-5,
  'mirrored inward reach keeps left/right wrist positions symmetric in Y');
assert.ok(Math.abs(inwardPose.leftWrist.z - inwardPose.rightWrist.z) < 1e-5,
  'mirrored inward reach keeps left/right wrist positions symmetric in Z');

// Axial rotation is about the humerus: it changes the bent forearm/wrist pose
// without translating the elbow centre.
joints.setPose({rightShoulderSwing: 35, rightElbow: 90});
const beforeAxial = joints.posedSkeleton();
joints.setPose({rightShoulderSwing: 35, rightElbow: 90, rightShoulderRotation: 65});
const afterAxial = joints.posedSkeleton();
assert.ok(afterAxial.rightElbow.distanceTo(beforeAxial.rightElbow) < 1e-6,
  'humeral axial rotation preserves the elbow centre');
assert.ok(afterAxial.rightWrist.distanceTo(beforeAxial.rightWrist) > 0.02,
  'humeral axial rotation changes the bent forearm/wrist orientation');

joints.setPose({bob: 10});
joints.update(time += 1 / 60);
assert.ok(Math.abs(head.matrix.elements[14] - headRestMatrix.elements[14] - 0.1) < 1e-6,
  'the separate head mesh follows the torso root bob');
assert.ok(Math.abs(joints.posedSkeleton().head.z - rest.head.z - 0.1) < 1e-6, 'body bobs');
joints.setPose({headPitch: 8});
joints.update(time += 1 / 60);
const headTurn = new THREE.Quaternion().setFromRotationMatrix(head.matrix);
assert.ok(Math.abs(headTurn.x) > 0.05, 'the separate head mesh pitches around the neck');
joints.setPose({});
joints.update(time += 1 / 60);
joints.update(time += 1 / 60);
assert.ok(Math.abs(head.matrix.elements[14] - headRestMatrix.elements[14]) < 1e-6,
  'the head mesh returns to its rest transform');

// Curving the spine bends the back in two steps: the head travels furthest, the
// pelvis stays put, and the shoulders travel with the chest.
joints.setPose({bob: 0.001});
const straight = joints.posedSkeleton();
joints.setPose({spine: 40});
const curved = joints.posedSkeleton();
const spineShift = name => curved[name].y - straight[name].y - (curved.pelvis.y - straight.pelvis.y);
assert.ok(Math.abs(spineShift('spine')) < 1e-6, 'the base of the back moved: ' + spineShift('spine'));
assert.ok(spineShift('chest') > 0.05 && spineShift('neck') > spineShift('chest') * 2, 'the back does not curve forward');
assert.ok(spineShift('rightShoulder') > spineShift('chest'), 'the shoulders do not follow the chest');
joints.setPose({});
for (let i = 0; i < 4; i++) joints.update(time += 1 / 60);

// GPU mode keeps a current CPU picking mirror and falls back while tools read all vertices.
joints.gpu = true;
joints.setPose({rightShoulder: 42});
joints.update(time += 1 / 60);
assert.equal(joints.usingGpu, true, 'GPU mode draws the posed body on the GPU');
const cpuMirror = joints.meshes[0].geometry.getAttribute('position').array;
const mirrorBeforeSync = cpuMirror.slice();
joints.sync();
assert.ok(cpuMirror.some((value, i) => Math.abs(value - mirrorBeforeSync[i]) > 1e-5),
  'GPU mode refreshes the CPU mirror for texture painting/marking raycasts');
joints.needsVertices = true;
joints.update(time += 1 / 60);
assert.equal(joints.usingGpu, false, 'full-vertex skin interaction temporarily selects CPU posing');
joints.needsVertices = false;
joints.update(time += 1 / 60);
assert.equal(joints.usingGpu, true, 'GPU posing resumes after the full-vertex interaction');
joints.gpu = false;
joints.update(time += 1 / 60);
assert.equal(joints.usingGpu, false, 'GPU off returns drawing to the CPU posed meshes');
joints.gpu = 'fast';
joints.update(time += 1 / 60);
assert.equal(joints.usingGpu, 'fast', 'fast mode bends the drawn body on the GPU');
joints.needsVertices = true;
joints.update(time += 1 / 60);
assert.equal(joints.usingGpu, false, 'fast mode also yields to full-vertex interaction');
joints.needsVertices = false;
joints.gpu = false;
joints.update(time += 1 / 60);
joints.setPose({});
for (let i = 0; i < 4; i++) joints.update(time += 1 / 60);

// The hand on screen must stay with the skeleton wrist when the shoulder is raised.
for (const pose of [{rightShoulder: 85}, {rightShoulder: 60, rightShoulderSwing: 30, rightElbow: 45}]) {
  joints.setPose(pose);
  joints.update(time += 1 / 60);
  const wrist = joints.posedSkeleton().rightWrist, p = joints.meshes[0].geometry.getAttribute('position');
  let gap = Infinity;
  for (let i = 0; i < p.count; i++) gap = Math.min(gap, new THREE.Vector3().fromBufferAttribute(p, i).distanceTo(wrist));
  assert.ok(gap < 0.2, 'hand follows the wrist: ' + gap);
}
const gain = (pose, name) => {
  joints.setPose(pose);
  joints.update(time += 1 / 60);
  return joints.muscles().find(m => m.muscle.side === 1 && m.muscle.name === name).gain;
};
assert.ok(gain({rightKnee: 100}, 'Hamstrings') > 0.02, 'hamstrings bunch when the knee bends');
assert.ok(gain({rightKnee: 100}, 'Quadriceps') < 0, 'quadriceps stretch');
assert.ok(gain({rightHip: -25}, 'Glute') > 0.02, 'glute bunches when the leg goes back');
assert.ok(gain({rightHip: 70}, 'Glute') < 0, 'glute stretches when the leg comes forward');
joints.showSkeleton(true);
joints.update(time += 1 / 60);
joints.showSkeleton(false);
// The lowest foot joint stays at floor level through the stride.
for (let t = 0; t < 1.6; t += 0.1) {
  joints.setPose(MOTIONS.walk(t));
  const s = joints.posedSkeleton();
  const low = Math.min(s.leftToe.z, s.rightToe.z, s.leftAnkle.z - 0.0372 * 7.68, s.rightAnkle.z - 0.0372 * 7.68);
  assert.ok(Math.abs(low + 4.54) < 0.2, 'foot on floor at ' + t.toFixed(1) + ': ' + (low + 4.54).toFixed(2));
}
// Thicker legs get bigger muscles.
const radius = thickness => {
  const tubes = [-1, 1].map(side => new THREE.Mesh(new THREE.CylinderGeometry(thickness, thickness, 3.6, 40, 120, true)
    .rotateX(Math.PI / 2).translate(side * 0.42, 0, -2.3)));
  const built = createJoints({THREE, bodyGroup: new THREE.Group().add(...tubes), meshes: tubes});
  return built.muscles().find(m => m.muscle.name === 'Quadriceps').muscle.R;
};
assert.ok(radius(0.45) > radius(0.32) * 1.2, 'muscles follow thickness');
// Each breast has soft tissue, and it lifts with the arm on the same side only.
assert.equal(joints.report().bust.length, 2);
const apexHeight = side => {
  const at = new THREE.Vector3(...joints.report().bust[side]);
  const source = meshes[0].geometry.getAttribute('position'), v = new THREE.Vector3();
  let best = 0;
  for (let i = 1; i < source.count; i++) {
    if (v.fromBufferAttribute(source, i).distanceTo(at) < v.fromBufferAttribute(source, best).distanceTo(at)) best = i;
  }
  return joints.meshes[0].geometry.getAttribute('position').getZ(best);
};
joints.setPose({rightShoulder: 0.001});
for (let i = 0; i < 200; i++) joints.update(time += 1 / 60);
const before2 = [apexHeight(0), apexHeight(1)];
joints.setPose({rightShoulder: 90});
for (let i = 0; i < 200; i++) joints.update(time += 1 / 60);
assert.ok(apexHeight(1) - before2[1] > 0.04, 'raised side lifts');
assert.ok(Math.abs(apexHeight(0) - before2[0]) < 0.02, 'other side stays');
run({rightKnee: 90});
assert.ok(bounds(2).min.y < -0.6, 'knee bends backwards');
assert.ok(bounds(1).min.y > -0.4, 'other leg stays put');
joints.setPose();
const armBounds = () => bounds(0);
run({leftShoulderSwing: 60, rightShoulderSwing: 60});
const forward = armBounds().max.y;
run({leftShoulderSwing: -40, rightShoulderSwing: -40});
const back = armBounds().min.y;
run({leftShoulderSwing: 0.001});
assert.ok(forward > armBounds().max.y + 0.5, 'arms swing forward');
assert.ok(back < armBounds().min.y - 0.3, 'arms swing back');
for (let t = 0; t < 2; t += 0.1) { run(MOTIONS.walk(t)); run(MOTIONS.wave(t)); }
for (const m of joints.meshes) assert.ok(m.geometry.getAttribute('position').array.every(Number.isFinite));
joints.setPose();
for (let i = 0; i < 300; i++) joints.update(time += 1 / 60);
assert.equal(joints.active, false, 'settles back');
meshes.forEach((m, i) => {
  assert.ok(m.visible);
  assert.deepEqual(m.geometry.getAttribute('position').array, before[i], 'sources untouched');
});
assert.equal(joints.report().mode, 'shapes');
// A mesh the generator cannot reproduce must still raise its arm.
const other = new THREE.Mesh(createUpperBodyGeometry({THREE, abductionDegrees: 20}));
other.geometry.userData.bodySurface.landmarks = meshes[0].geometry.userData.bodySurface.landmarks;
const group = new THREE.Group().add(other);
const fallbackWarnings = [];
const originalWarn = console.warn;
let fallback;
try {
  console.warn = (...args) => fallbackWarnings.push(args);
  fallback = createJoints({THREE, bodyGroup: group, meshes: [other]});
} finally {
  console.warn = originalWarn;
}
assert.equal(fallbackWarnings.length, 1, 'fallback reports its expected shoulder-shape mismatch once');
assert.match(fallbackWarnings[0][0], /Raised shoulder shapes do not fit this mesh/);
assert.equal(fallback.report().mode, 'bones');
fallback.setPose({rightShoulder: 85});
fallback.update(0);
const reach = g => new THREE.Box3().setFromBufferAttribute(g.getAttribute('position')).max.x;
assert.ok(reach(fallback.meshes[0].geometry) > reach(other.geometry) + 1, 'fallback raises the arm');
// The app joins the upper body to a torso seam higher than the default, which changes the row count.
const plain = meshes[0].geometry.getAttribute('position');
const points = Array.from({length: 168}, (_, i) => [plain.getX(i), plain.getY(i), plain.getZ(i) + 0.25]);
const seamed = new THREE.Mesh(createUpperBodyGeometry({THREE,
  seam: {z: points[0][2], points, slopes: points.map(() => [0, 0])}}));
assert.notEqual(seamed.geometry.getAttribute('position').count, plain.count);
const fitted = createJoints({THREE, bodyGroup: new THREE.Group().add(seamed), meshes: [seamed]});
assert.equal(fitted.report().mode, 'shapes', JSON.stringify(fitted.report()));
// A garment's child meshes follow the skin too, and hide with their parent.
const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
const toes = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
const followers = createFollowers({THREE, bodyGroup: new THREE.Group().add(cloth.add(toes)),
  garments: [cloth], rest: [new THREE.Vector3()], allowed: () => true});
followers.show(true);
followers.update(new Float32Array([1, 0, 0]), new Float32Array([0, 0, 0, 1]));
assert.equal(followers.meshes.length, 2);
assert.ok(followers.meshes[1].geometry.getAttribute('position').getX(0) > 0.9);
cloth.visible = false;
followers.update(new Float32Array([1, 0, 0]), new Float32Array([0, 0, 0, 1]));
assert.ok(followers.meshes.every(mesh => !mesh.visible), 'children hide with the garment');
// A posed outline is built from points alone and follows them.
const ring = x => Float32Array.from({length: 360 * 3}, (_, i) => {
  const a = (i / 3 | 0) * Math.PI / 180;
  return [Math.cos(a) * x, Math.sin(a) * x, -0.5][i % 3];
});
assert.ok(Math.abs(createBodyOutline([], {points: ring(0.6)}).radiusAt(0, 1, -0.5) - 0.6) < 0.02);
assert.ok(Math.abs(createBodyOutline([], {points: ring(0.9)}).radiusAt(1, 0, -1) - 0.9) < 0.02, 'carries downwards');
// The real SDF hands stay on their wrists while posed, and their fingers still move.
{
  const torso = new THREE.CylinderGeometry(1, 1, 1, 8).toNonIndexed();
  const z = -4.54 + 0.643 * 7.68, positions = [], indices = [];
  for (let row = 0; row <= 100; row++) {
    for (let c = 0; c <= 168; c++) {
      const a = c / 168 * Math.PI * 2;
      positions.push(Math.cos(a) * 0.62, Math.sin(a) * 0.42, z - (100 - row) * 0.01);
      if (row < 100 && c < 168) {
        const i = row * 169 + c;
        indices.push(i, i + 1, i + 170, i, i + 170, i + 169);
      }
    }
  }
  torso.dispose();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.userData.bodySurface = {angularSegments: 168, verticalSegments: 100};
  const group = new THREE.Group();
  const upper = attachUpperBody({body: {geometry, meshes: []}, bodyGroup: group, material: new THREE.MeshBasicMaterial()});
  const hands = upper.hands.map(hand => hand.group);
  const fingers = createHandRig({geometry: upper.mesh.geometry, hands: upper.hands});
  const posing = createJoints({THREE, bodyGroup: group, meshes: upper.meshes, hands: upper.hands, handRig: fingers});
  assert.equal(posing.report().mode, 'shapes');
  const anatomicalRest = posing.posedSkeleton();
  for (const side of ['left', 'right']) for (const digit of ['Index', 'Middle', 'Ring', 'Little', 'Thumb']) {
    const joints = digit === 'Thumb' ? ['CMC', 'MCP', 'IP', 'Tip'] : ['MCP', 'PIP', 'DIP', 'Tip'];
    for (const joint of joints) {
      assert.ok(anatomicalRest[side + digit + joint], 'skeleton includes ' + side + ' ' + digit + ' ' + joint);
    }
  }
  const restIndexPip = anatomicalRest.rightIndexPIP.clone();
  const restMiddlePip = anatomicalRest.rightMiddlePIP.clone();
  const rightHand = upper.hands.find(hand => hand.side === 'right');
  fingers.pose({right: {index: {mcp: 0.82, pip: 0.58, dip: 0.34}}});
  const articulated = posing.posedSkeleton();
  const liveHands = fingers.jointPositions();
  const expectedIndexPip = liveHands.right.index.pip.clone().applyMatrix4(rightHand.group.matrix);
  const expectedMiddlePip = liveHands.right.middle.pip.clone().applyMatrix4(rightHand.group.matrix);
  const pipTravel = expectedIndexPip.distanceTo(restIndexPip);
  assert.ok(pipTravel > 1e-4,
    'articulated PIP moves in fitted character space: ' + pipTravel);
  assert.ok(articulated.rightIndexPIP.distanceTo(expectedIndexPip) < 1e-8,
    'skeleton PIP matches the fitted hand rig landmark');
  assert.ok(articulated.rightMiddlePIP.distanceTo(expectedMiddlePip) < 1e-8,
    'the unposed finger skeleton matches its independent rig landmark');
  assert.ok(articulated.rightMiddlePIP.distanceTo(restMiddlePip) < 1e-8,
    'the other finger skeleton remains independent');
  const wristOf = hand => new THREE.Vector3(0, 0.42, 0).applyMatrix4(hand.matrix);
  const home = hands.map(hand => hand.matrix.clone());
  const source = upper.mesh.geometry.getAttribute('position'), v = new THREE.Vector3();
  const rings = hands.map(hand => [...Array(source.count).keys()]
    .filter(i => v.fromBufferAttribute(source, i).distanceTo(wristOf(hand)) < 0.16));
  const centre = (attribute, ids) => ids.reduce((s, i) => s.add(v.fromBufferAttribute(attribute, i)), new THREE.Vector3())
    .divideScalar(ids.length);
  const offsets = hands.map((hand, k) => wristOf(hand).distanceTo(centre(source, rings[k])));
  let clock = 0;
  for (const pose of [{rightShoulder: 85, rightElbow: 80}, {leftShoulder: 60, leftShoulderSwing: 40, leftElbow: 90},
    {rightShoulderSwing: -30, bob: 8}, MOTIONS.walk(0.4), MOTIONS.wave(1)]) {
    posing.setPose(pose);
    for (let i = 0; i < 4; i++) posing.update(clock += 1 / 60);
    const posed = posing.meshes[0].geometry.getAttribute('position');
    hands.forEach((hand, k) => {
      const gap = wristOf(hand).distanceTo(centre(posed, rings[k]));
      assert.ok(rings[k].length > 8 && Math.abs(gap - offsets[k]) < 0.03, 'hand stays on the wrist: ' + gap);
    });
  }
  // Fingers bend during the wave.
  const skin = upper.hands[0].geometry.getAttribute('position');
  const open = skin.array.slice();
  fingers.pose({right: {index: 1, middle: 1, ring: 1, little: 1}});
  posing.update(clock += 1 / 60);
  assert.ok(skin.array.some((value, i) => Math.abs(value - open[i]) > 0.2), 'fingers move while posed');
  posing.setPose();
  for (let i = 0; i < 300; i++) posing.update(clock += 1 / 60);
  hands.forEach((hand, k) => assert.ok(hand.matrix.equals(home[k]), 'hand returns to rest'));
}

if (GAIT_REFERENCE.available) {
  assert.ok(GAIT_REFERENCE.participants >= 1, 'reference gait includes participant data');
  for (const [name, curve] of Object.entries(GAIT_REFERENCE.samples)) {
    assert.equal(curve.length, 101, name + ' is normalized to 101 gait-cycle samples');
    assert.ok(curve.every(Number.isFinite), name + ' contains finite gait samples');
  }
  const atStart = MOTIONS.walk(0), atEnd = MOTIONS.walk(GAIT_REFERENCE.strideSeconds);
  for (const key of Object.keys(atStart)) {
    assert.ok(Math.abs(atStart[key] - atEnd[key]) < 1e-5, key + ' is periodic over one stride');
  }
  const phases = Array.from({length: 101}, (_, i) => MOTIONS.walk(i * GAIT_REFERENCE.strideSeconds / 100));
  assert.ok(Math.max(...phases.map(p => p.headPitch)) - Math.min(...phases.map(p => p.headPitch)) > 0.01,
    'head pitch follows the measured gait-cycle profile');
}

console.log('joints: ok', plain.count, seamed.geometry.getAttribute('position').count, fitted.report());
