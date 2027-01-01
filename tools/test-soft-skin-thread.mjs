// The threaded soft skin must draw what the direct one draws.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createJoints, MOTIONS} from '../src/fabric/joints.js';
import {createSoftSkin} from '../src/fabric/soft-skin.js';
import {createThreadedSoftSkin, hostSoftSkin} from '../src/fabric/soft-skin-thread.js';

const {port1, port2} = new MessageChannel();
hostSoftSkin(port2, THREE, createSoftSkin);

function build(threaded) {
  const body = new THREE.Group(), mesh = new THREE.Mesh(createUpperBodyGeometry({THREE}));
  body.add(mesh);
  const joints = createJoints({THREE, bodyGroup: body, meshes: [mesh]});
  const local = createSoftSkin({THREE, meshes: [mesh]});
  const skin = threaded ? createThreadedSoftSkin({THREE, local, meshes: [mesh], port: port1,
    onFail: error => { throw error; }}) : local;
  joints.anchors = skin.anchors;
  return {mesh, joints, skin};
}

const direct = build(false), threaded = build(true);
const runs = [direct, threaded];
const point = attribute => new THREE.Vector3().fromBufferAttribute(attribute, 2000);
const presses = runs.map(({mesh, skin}) => {
  skin.setVolumetric(true, 'breast');
  return skin.beginPress(point(mesh.geometry.attributes.position), point(mesh.geometry.attributes.normal), {hand: true});
});
for (let frame = 0; frame < 60; frame++) {
  for (const [i, {joints, skin}] of runs.entries()) {
    joints.setPose(MOTIONS.hop(frame / 60));
    joints.update(frame / 60);
    if (frame === 30) skin.endPress(presses[i]);
    skin.drive(joints.motion, 1 / 60);
    skin.step(1 / 60);
  }
  await threaded.skin.settled();
  for (const name of ['position', 'normal']) {
    const a = direct.mesh.geometry.attributes[name].array, b = threaded.mesh.geometry.attributes[name].array;
    let most = 0;
    for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
    assert.ok(most < 1e-5, `frame ${frame}: ${name} differs by ${most}`);
  }
}
port1.close(); port2.close();
console.log('The threaded soft skin matches the direct one over 60 frames.');
