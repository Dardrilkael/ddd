#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createGpuPose} from '../src/fabric/gpu-pose.js';

const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.Float32BufferAttribute([
  0, 0, 0, 1, 0, 0, 0, 1, 0
], 3));
geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
  0, 0, 1, 0, 0, 1, 0, 0, 1
], 3));
geometry.setAttribute('restPosition', new THREE.Float32BufferAttribute([
  0, 0, 0, 1, 0, 0, 0, 1, 0
], 3));
geometry.setAttribute('skinTone', new THREE.Float32BufferAttribute(new Array(12).fill(0), 4));
geometry.setAttribute('detail', new THREE.Float32BufferAttribute(new Array(12).fill(0), 4));
geometry.setAttribute('skinPart', new THREE.Float32BufferAttribute([0, 0, 0], 1));
geometry.setIndex([0, 1, 2]);

const source = new THREE.MeshStandardMaterial({color: 0xc89478, roughness: 0.62});
const skinTexture = new THREE.Texture();
let mode = 'procedural', hookCalls = 0;
source.onBeforeCompile = shader => {
  hookCalls++;
  Object.assign(shader.uniforms, {
    markCount: {value: 3},
    skinMap: {value: skinTexture}
  });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>',
      '#include <common>\\nattribute vec3 restPosition;\\nattribute vec4 skinTone;\\nvarying vec3 vRest;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\\nvRest = restPosition;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\\nuniform int markCount;\\nuniform sampler2D skinMap;');
};
source.customProgramCacheKey = () => 'skin-' + mode;
const mesh = new THREE.Mesh(geometry, source);
const bodyGroup = new THREE.Group();
bodyGroup.add(mesh);
const bones = [{q: new THREE.Quaternion(), t: new THREE.Vector3()}];
let renders = 0;
const renderer = {
  extensions: {has: name => name === 'EXT_color_buffer_float'},
  getRenderTarget: () => null,
  setRenderTarget: () => {},
  render: () => { renders++; },
  readRenderTargetPixels: (_target, _x, _y, _width, _height, pixels) => pixels.fill(0)
};
const count = 3;
const gpu = createGpuPose({
  THREE, renderer, bodyGroup,
  parts: [{source: mesh, weld: Uint32Array.from([0, 1, 2])}],
  bones,
  data: {
    count,
    rest: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    restNormal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    detail: new Float32Array(9),
    mask: new Float32Array([1, 1, 1]),
    bent: new Float32Array([1, 1, 1]),
    boneIds: new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    neighbours: [[[1]], [[0], [2]], [[1]]],
    faces: [[[1, 2]], [[2, 0]], [[0, 1]]],
    ties: [null, null, null],
    iterations: 2
  }
});
const posed = gpu.meshes[0], material = posed.material;
for (const name of ['restPosition', 'skinTone', 'detail', 'skinPart', 'aWeld']) {
  assert.ok(posed.geometry.getAttribute(name), 'GPU copy keeps ' + name);
}
assert.deepEqual(Array.from(posed.geometry.getAttribute('aWeld').array), [0, 1, 2]);

const shader = {
  uniforms: {},
  vertexShader: [
    '#include <common>',
    'void main() {',
    '  #include <beginnormal_vertex>',
    '  #include <begin_vertex>',
    '}'
  ].join('\\n'),
  fragmentShader: [
    '#include <common>',
    'void main() {',
    '  #include <color_fragment>',
    '  gl_FragColor = vec4(1.0);',
    '}'
  ].join('\\n')
};
material.onBeforeCompile(shader, {});
assert.equal(hookCalls, 1, 'the original skin-texture shader hook is retained');
assert.ok(shader.uniforms.skinMap?.value === skinTexture, 'painted skin map uniform is retained');
assert.equal(shader.uniforms.markCount?.value, 3, 'skin mark uniforms are retained');
assert.match(shader.vertexShader, /attribute vec3 restPosition/);
assert.match(shader.vertexShader, /attribute vec4 skinTone/);
assert.match(shader.vertexShader, /varying vec3 vRest/);
assert.match(shader.vertexShader, /attribute float aWeld/);
assert.match(shader.vertexShader, /texelFetch\\(uPosed, weldCell\\(\\), 0\\)/);
assert.match(shader.vertexShader, /texelFetch\\(uNormals, here, 0\\)/);
assert.ok(!shader.vertexShader.includes('\\\\n'),
  'GPU shader source contains actual line breaks rather than literal backslash-n tokens');
assert.ok(shader.vertexShader.includes('uniform highp sampler2D uPosed'));
assert.match(shader.fragmentShader, /uniform int markCount/);
assert.match(shader.fragmentShader, /uniform sampler2D skinMap/);
assert.equal(material.customProgramCacheKey(), 'skin-procedural|gpu-pose-v3');

const versionBefore = material.version;
mode = 'full-atlas';
source.color.set(0xffffff);
source.needsUpdate = true;
gpu.syncMaterials();
assert.ok(material.version > versionBefore, 'changing skin texture mode invalidates the GPU material program');
assert.ok(material.color.equals(source.color), 'runtime skin color is synchronized to the GPU material');
assert.equal(material.customProgramCacheKey(), 'skin-full-atlas|gpu-pose-v3');

mode = 'projected-image';
source.needsUpdate = true;
gpu.show(() => true);
assert.equal(material.customProgramCacheKey(), 'skin-projected-image|gpu-pose-v3');
assert.equal(posed.visible, true);
gpu.show(null);
assert.equal(posed.visible, false);

const before = renders;
gpu.update(new Float32Array(9), new Float32Array(9));
assert.equal(renders - before, 7,
  'GPU update runs bend, two relaxation passes, combine, tie and normal reconstruction');
assert.equal(gpu.read().length, 9, 'GPU readback returns xyz per welded vertex');
posed.geometry.dispose();
geometry.dispose();
skinTexture.dispose();
material.dispose();
source.dispose();
console.log('GPU pose preserves skin materials and runs the staged compute pipeline.');
