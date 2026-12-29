#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createUpperBodyGeometry} from '../src/fabric/upper-body/upper-body.js';
import {createSoftSkin} from '../src/fabric/soft-skin.js';
import {createJoints} from '../src/fabric/joints.js';

const STEP = 1 / 60;
const FRAMES = 60 * 5;
const FREQUENCY = 1.2;
const AMPLITUDE = 8;

function simulate(gpuEnabled) {
  const mesh = new THREE.Mesh(createUpperBodyGeometry({THREE}));
  const group = new THREE.Group();
  group.add(mesh);
  const skin = createSoftSkin({THREE, meshes: [mesh]});
  const joints = createJoints({THREE, bodyGroup: group, meshes: [mesh]});
  // The particle-motion regression is Node-only. A pass-through renderer stub
  // exercises GPU-mode scheduling; real shader compilation is covered by
  // test:gpu-webgl in Chromium/SwiftShader.
  joints.renderer = {
    extensions: {has: name => name === 'EXT_color_buffer_float'},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    render: () => {},
    readRenderTargetPixels: (_target, _x, _y, _width, _height, pixels) => pixels.fill(0)
  };
  joints.anchors = skin.anchors;
  joints.gpu = gpuEnabled;

  const position = mesh.geometry.getAttribute('position');
  const rest = position.array.slice();
  const initialPositionVersion = position.version;
  const bust = [...Array(position.count).keys()].filter(i => skin.regionAt(mesh, i) === 'bust');
  assert.ok(bust.length > 100, 'the test body contains enough bust vertices');
  let peak = 0, peakVertex = -1;

  for (let frame = 0; frame < FRAMES; frame++) {
    const time = (frame + 1) * STEP;
    const bob = AMPLITUDE * Math.sin(2 * Math.PI * FREQUENCY * time);
    joints.setPose({bob});
    joints.update(time);
    const motion = joints.motion;
    assert.ok(motion, 'joint motion is available during the pose');
    skin.drive(motion, STEP);
    skin.step(STEP);

    for (const i of bust) {
      const o = i * 3;
      const moved = Math.hypot(
        position.array[o] - rest[o],
        position.array[o + 1] - rest[o + 1],
        position.array[o + 2] - rest[o + 2]
      );
      if (moved > peak) { peak = moved; peakVertex = i; }
    }
  }
  const result = {gpuEnabled, peak, peakVertex, bustVertices: bust.length,
    positionUploadVersions: position.version - initialPositionVersion,
    usingGpu: joints.usingGpu, anchors: skin.anchors.length};
  skin.dispose();
  joints.setPose({});
  joints.update(FRAMES * STEP + STEP);
  return result;
}

const cpu = simulate(false);
const gpu = simulate(true);
console.log('CPU/GPU secondary-motion comparison:', {cpu, gpu});
assert.ok(cpu.peak > 0.001, 'CPU reference produces measurable bust jiggle');
assert.ok(gpu.peak > 0.001, 'GPU mode retains measurable bust jiggle');
assert.ok(gpu.usingGpu, 'GPU mode is actually active during the test');
assert.ok(gpu.positionUploadVersions > 0,
  'GPU-mode momentum writes must mark the shared source position buffer for upload');
const ratio = gpu.peak / cpu.peak;
assert.ok(ratio >= 0.9 && ratio <= 1.1,
  'GPU secondary motion should match CPU within 10%; ratio=' + ratio.toFixed(3));
console.log('GPU pose preserves CPU-equivalent soft-skin jiggle.');
