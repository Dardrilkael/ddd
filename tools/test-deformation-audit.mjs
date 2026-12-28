#!/usr/bin/env node
// Audit regression tests. Real generated upper body; stand-in leg tubes. No body data needed.
// `todo` tests describe defects found by the audit: they run and report, but do not fail the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createSoftSkin} from '../src/fabric/soft-skin.js';
import {createJoints} from '../src/fabric/joints.js';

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

test('a second nearby fingertip keeps the first dent', {todo: 'presses overwrite each other'}, () => {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const up = new THREE.Vector3(0, 0, 1).addScaledVector(b.n, -b.n.z).normalize();
  skin.beginPress(b.at, b.n);
  skin.beginPress(b.at.clone().addScaledVector(up, 0.12), b.n);
  run(skin, 30);
  assert.ok(skin.depthAt(b.mesh, b.apex) > 0.01, 'depth ' + skin.depthAt(b.mesh, b.apex));
});

test('arm skin does not take leg or bust tissue', {todo: 'tissue is classified by height only'}, () => {
  const b = body(), skin = createSoftSkin({THREE, meshes: [b.mesh]});
  const wrong = new Set();
  for (let i = b.info.armStart; i < b.position.count; i++) {
    const region = skin.regionAt(b.mesh, i);
    if (['bust', 'abdomen', 'hips', 'thigh', 'knee', 'ankle', 'foot'].includes(region)) wrong.add(region);
  }
  assert.deepEqual([...wrong], []);
});

test('the bust apex belongs to a chest zone', {todo: 'zone heights use mesh extent, not stature'}, () => {
  const b = body();
  // One small triangle at floor level stands in for the feet.
  const f = b.info.floorZ, g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, f, 0.01, 0, f, 0, 0.01, f], 3));
  g.setIndex([0, 1, 2]);
  g.computeVertexNormals();
  const skin = createSoftSkin({THREE, meshes: [b.mesh, new THREE.Mesh(g)], regionOf: () => 'bust'});
  assert.equal(skin.zoneAt(b.mesh, b.apex), 'chestR');
});
