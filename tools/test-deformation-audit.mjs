#!/usr/bin/env node
// Audit regression tests. Real generated upper body; stand-in leg tubes. No body data needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createSoftSkin} from '../src/fabric/soft-skin.js';
import {createJoints} from '../src/fabric/joints.js';
import {createHandContact} from '../src/fabric/hand-contact.js';

const V = () => new THREE.Vector3();

function body() {
  const mesh = new THREE.Mesh(createUpperBodyGeometry({THREE}));
  const info = mesh.geometry.userData.bodySurface;
  const position = mesh.geometry.getAttribute('position'), normal = mesh.geometry.getAttribute('normal');
  const point = i => V().fromBufferAttribute(position, i);
  // Most forward vertex of the right bust, chosen as joints.js chooses it.
  let apex = -1;
  for (let i = 0; i < info.armStart; i++) {
    const p = point(i), h = (p.z - info.floorZ) / info.stature, out = p.x / info.stature;
    if (h < 0.68 || h > 0.76 || out < 0.025 || out > 0.085) continue;
    if (apex < 0 || p.y > position.getY(apex)) apex = i;
  }
  return {mesh, info, position, point, apex, at: point(apex), n: V().fromBufferAttribute(normal, apex)};
}

const run = (skin, frames, dt = 1 / 60) => { for (let i = 0; i < frames; i++) skin.step(dt); };

test('a press dents the bust and release restores the exact rest shape', () => {
  const b = body(), rest = b.position.array.slice();
  const skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const id = skin.beginPress(b.at, b.n);
  run(skin, 30);
  assert.ok(skin.depthAt(b.mesh, b.apex) > 0.01);
  skin.endPress(id);
  run(skin, 600);
  assert.deepEqual(b.position.array, rest);
});

test('soft skin gives the same result at 30 and 60 frames per second', () => {
  const depth = (frames, dt) => {
    const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
    skin.beginPress(b.at, b.n);
    run(skin, frames, dt);
    return skin.depthAt(b.mesh, b.apex);
  };
  assert.ok(Math.abs(depth(30, 1 / 60) - depth(15, 1 / 30)) < 1e-4);
});

// Mean front (+1) or back (-1) reach of the selected vertices once a pose has settled.
let clock = 0;
function reach(joints, meshIndex, ids, face, pose) {
  joints.setPose(pose);
  for (let i = 0; i < 90; i++) joints.update(clock += 1 / 60);
  const position = joints.meshes[meshIndex].geometry.getAttribute('position');
  return ids.reduce((sum, i) => sum + face * position.getY(i), 0) / ids.length;
}

function select(geometry, from, to, at, face) {
  const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
  const axis = to.clone().sub(from);
  return [...Array(p.count).keys()].filter(i => {
    const d = V().fromBufferAttribute(p, i).sub(from), t = d.dot(axis) / axis.lengthSq();
    return Math.abs(t - at) < 0.05 && face * n.getY(i) > 0.8 && d.addScaledVector(axis, -t).length() < 0.5;
  });
}

test('biceps and calf swell when their joint bends', () => {
  const leg = side => new THREE.CylinderGeometry(0.3, 0.15, 2.4, 40, 80, true)
    .rotateX(Math.PI / 2).translate(side * 0.42, 0.02, -2);
  const meshes = [createUpperBodyGeometry({THREE}), leg(-1), leg(1)].map(g => new THREE.Mesh(g));
  const joints = createJoints({THREE, bodyGroup: new THREE.Group().add(...meshes), meshes});
  const s = joints.skeleton;
  for (const [meshIndex, a, b, at, face, joint, angle] of [
    [0, 'rightShoulder', 'rightElbow', 0.55, 1, 'rightElbow', 90],
    [2, 'rightKnee', 'rightAnkle', 0.28, -1, 'rightAnkle', 30]
  ]) {
    const ids = select(meshes[meshIndex].geometry, s[a].position, s[b].position, at, face);
    assert.ok(ids.length, joint + ' sample is empty');
    const still = reach(joints, meshIndex, ids, face, {bob: 0.001});
    const bent = reach(joints, meshIndex, ids, face, {[joint]: angle});
    assert.ok(bent > still + 0.005, joint + ' swell ' + (bent - still));
  }
});

test('a second nearby fingertip keeps the first dent', () => {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const up = new THREE.Vector3(0, 0, 1).addScaledVector(b.n, -b.n.z).normalize();
  skin.beginPress(b.at, b.n);
  skin.beginPress(b.at.clone().addScaledVector(up, 0.12), b.n);
  run(skin, 30);
  assert.ok(skin.depthAt(b.mesh, b.apex) > 0.01, 'depth ' + skin.depthAt(b.mesh, b.apex));
});

test('arm skin does not take leg or bust tissue', () => {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const wrong = new Set();
  for (let i = b.info.armStart; i < b.position.count; i++) {
    const region = skin.regionAt(b.mesh, i);
    if (['bust', 'abdomen', 'hips', 'thigh', 'knee', 'ankle', 'foot'].includes(region)) wrong.add(region);
  }
  assert.deepEqual([...wrong], []);
});

test('the bust apex belongs to a chest zone and arms belong to none', () => {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  assert.equal(skin.zoneAt(b.mesh, b.apex), 'chestR');
  for (let i = b.info.armStart; i < b.position.count; i++) assert.equal(skin.zoneAt(b.mesh, i), null);
});

test('the pose spring does not filter soft-skin displacement again', () => {
  const b = body();
  const joints = createJoints({THREE, bodyGroup: new THREE.Group().add(b.mesh), meshes: [b.mesh]});
  const posed = joints.meshes[0].geometry.getAttribute('position');
  let time = 0;
  joints.setPose({bob: 1});
  for (let i = 0; i < 120; i++) joints.update(time += 1 / 60);
  const before = V().fromBufferAttribute(posed, b.apex);
  b.position.array[b.apex * 3 + 1] -= 0.02;
  joints.update(time += 1 / 60);
  assert.ok(Math.abs(before.y - posed.getY(b.apex) - 0.02) < 1e-3, 'first frame ' + (before.y - posed.getY(b.apex)));
});

test('a 3D fingertip presses the skin and releases it', () => {
  const b = body(), rest = b.position.array.slice();
  const skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const tip = b.at.clone().addScaledVector(b.n, 0.3);
  const contact = createHandContact({softSkin: skin, surfaces: () => skin.meshes,
    hands: [{side: 'right', group: new THREE.Group()}],
    handRig: {jointPositions: () => ({right: {index: {tip}}})}});
  const frame = count => { for (let i = 0; i < count; i++) { contact.update(); skin.step(1 / 60); } };
  frame(5);
  assert.equal(contact.count, 0);
  tip.copy(b.at).addScaledVector(b.n, 0.01);
  frame(60);
  assert.equal(skin.metrics.pressCount, 1, 'one steady press, no chatter');
  assert.ok(skin.depthAt(b.mesh, b.apex) > 0.005);
  tip.copy(b.at).addScaledVector(b.n, 0.3);
  frame(600);
  assert.equal(skin.metrics.pressCount, 0);
  assert.deepEqual(b.position.array, rest);
});

// Carry the whole body sideways and forwards at a steady speed, stop it dead,
// and follow the bust apex.
function jolt(fps) {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const count = b.position.count, start = b.position.array.slice();
  const points = start.slice(), rotation = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) rotation[i * 4 + 3] = 1;
  const motion = {points, rotation, parts: [{source: b.mesh, weld: Uint32Array.from({length: count}, (_, i) => i)}]};
  const track = [];
  for (let frame = 1; frame <= fps * 3; frame++) {
    const travel = 1.5 * Math.min(frame / fps, 0.5);
    for (let i = 0; i < count; i++) points[i * 3 + 1] = start[i * 3 + 1] + travel;
    skin.drive(motion, 1 / fps);
    skin.step(1 / fps);
    if (frame / fps > 0.5) track.push(b.position.array[b.apex * 3 + 1] - start[b.apex * 3 + 1]);
  }
  skin.drive(null, 1 / fps);
  return {b, start, skin, track};
}

test('bust tissue carries on when the body stops, then rings near 4 Hz', () => {
  const {track} = jolt(60);
  assert.ok(Math.max(...track.slice(0, 15)) > 0.01, 'carries on ' + Math.max(...track));
  const rising = [];
  for (let i = 1; i < track.length; i++) if (track[i - 1] <= 0 && track[i] > 0) rising.push(i / 60);
  assert.ok(Math.min(...track) < -0.002, 'swings back past rest');
  if (rising.length > 1) assert.ok(rising[1] - rising[0] > 0.18 && rising[1] - rising[0] < 0.36, 'period ' + (rising[1] - rising[0]));
});

test('momentum is about the same at 30 and 60 frames per second', () => {
  const peak = fps => Math.max(...jolt(fps).track);
  assert.ok(Math.abs(peak(30) / peak(60) - 1) < 0.25, peak(30) + ' vs ' + peak(60));
});

test('after moving, the skin returns to the exact rest shape', () => {
  const {b, start, skin} = jolt(60);
  for (let i = 0; i < 600; i++) { skin.drive(null, 1 / 60); skin.step(1 / 60); }
  assert.deepEqual(b.position.array, start);
});

test('the volume abdomen moves when the skeleton does, and reset clears it', () => {
  const b = body(), rest = b.position.array.slice(), count = b.position.count;
  // Call the front of the lower trunk "abdomen", as the generated upper body stops above it.
  const lower = i => i < b.info.armStart && rest[i * 3 + 1] > 0.1 && rest[i * 3 + 2] < b.info.floorZ + 0.72 * b.info.stature;
  const skin = createSoftSkin({THREE, meshes: [b.mesh], regionOf: (_, i) => lower(i) ? 'abdomen' : 'chest'});
  assert.equal(skin.setVolumetric(true), true);
  const points = rest.slice(), rotation = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) rotation[i * 4 + 3] = 1;
  const motion = {points, rotation, parts: [{source: b.mesh, weld: Uint32Array.from({length: count}, (_, i) => i)}]};
  const moved = () => {
    let worst = 0;
    for (let i = 0; i < count; i++) if (lower(i)) worst = Math.max(worst, Math.abs(b.position.array[i * 3 + 1] - rest[i * 3 + 1]));
    return worst;
  };
  let peak = 0;
  for (let frame = 1; frame <= 60; frame++) {
    for (let i = 0; i < count; i++) points[i * 3 + 1] = rest[i * 3 + 1] + 1.5 * Math.min(frame / 60, 0.5);
    skin.drive(motion, 1 / 60);
    skin.step(1 / 60);
    if (frame > 30) peak = Math.max(peak, moved());
  }
  assert.ok(peak > 0.005, 'the belly carries on after the stop: ' + peak);
  skin.reset();
  skin.step(1 / 60);
  assert.ok(moved() < 1e-6, 'left after reset: ' + moved());
});

test('each volume part keeps the full press depth and leaves nothing behind', () => {
  for (const part of ['bust', 'arms']) {
    const b = body(), rest = b.position.array.slice();
    const skin = createSoftSkin({THREE, meshes: [b.mesh]});
    let at = b.apex;
    if (part === 'arms') {
      const arm = [...Array(b.position.count).keys()].filter(i => skin.regionAt(b.mesh, i) === 'upperArm');
      at = arm[arm.length >> 1];
    }
    const point = b.point(at), normal = V().fromBufferAttribute(b.mesh.geometry.getAttribute('normal'), at);
    const dent = volume => {
      skin.reset();
      assert.equal(skin.setVolumetric(volume, part), volume);
      const id = skin.beginPress(point, normal);
      run(skin, 40);
      const depth = -b.point(at).sub(point).dot(normal);
      skin.endPress(id);
      run(skin, 400);
      return depth;
    };
    const plain = dent(false), layered = dent(true);
    assert.ok(plain > 0.003 && layered > plain * 0.9, part + ' dent ' + plain + ' vs ' + layered);
    skin.setVolumetric(false, part);
    run(skin, 400);
    assert.deepEqual(b.position.array, rest);
  }
});

test('high detail stays finite, lights a dent and returns to the exact rest shape', () => {
  const b = body(), rest = b.position.array.slice();
  const normal = b.mesh.geometry.getAttribute('normal'), authored = normal.array.slice();
  const skin = createSoftSkin({THREE, meshes: [b.mesh]});
  assert.equal(skin.setDetail(true), true);
  assert.equal(skin.setVolumetric(true, 'bust'), true);
  const id = skin.beginPress(b.at, b.n);
  run(skin, 40);
  assert.ok(b.position.array.every(Number.isFinite) && normal.array.every(Number.isFinite));
  assert.ok(skin.depthAt(b.mesh, b.apex) > 0.003);
  assert.ok(normal.array.some((v, i) => Math.abs(v - authored[i]) > 0.02), 'normals follow the dent');
  skin.endPress(id);
  run(skin, 500);
  skin.setVolumetric(false, 'bust');
  skin.setDetail(false);
  run(skin, 400);
  assert.deepEqual(b.position.array, rest);
});

test('high detail also works with the breast-shaped volume', () => {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  skin.setDetail(true);
  if (!skin.setVolumetric(true, 'breast')) return;
  const id = skin.beginPress(b.at, b.n);
  run(skin, 60);
  assert.ok(b.position.array.every(Number.isFinite));
  skin.endPress(id);
  skin.setVolumetric(false, 'breast');
  skin.setDetail(false);
  assert.ok(b.mesh.geometry.getAttribute('normal').array.every(Number.isFinite));
});
