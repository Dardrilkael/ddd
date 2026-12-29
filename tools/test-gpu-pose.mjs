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
      '#include <common>\nattribute vec3 restPosition;\nattribute vec4 skinTone;\nvarying vec3 vRest;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = restPosition;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform int markCount;\nuniform sampler2D skinMap;');
};
source.customProgramCacheKey = () => 'skin-' + mode;
const mesh = new THREE.Mesh(geometry, source);
const bodyGroup = new THREE.Group();
bodyGroup.add(mesh);
const bones = [{q: new THREE.Quaternion(), t: new THREE.Vector3()}];
const gpu = createGpuPose({
  THREE, bodyGroup, parts: [{source: mesh, weld: Uint32Array.from([0, 1, 2])}],
  boneIds: new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  bones
});
const posed = gpu.meshes[0], material = posed.material;
assert.ok(posed.geometry.getAttribute('restPosition'), 'GPU copy keeps rest-space texture coordinates');
assert.ok(posed.geometry.getAttribute('skinTone'), 'GPU copy keeps procedural region tones');
assert.ok(posed.geometry.getAttribute('detail'), 'GPU copy keeps crease/detail data');
assert.ok(posed.geometry.getAttribute('skinPart'), 'GPU copy keeps the full-body atlas island ID');

const shader = {
  uniforms: {},
  vertexShader: [
    '#include <common>',
    'void main() {',
    '  #include <beginnormal_vertex>',
    '  #include <begin_vertex>',
    '}'
  ].join('\n'),
  fragmentShader: [
    '#include <common>',
    'void main() {',
    '  #include <color_fragment>',
    '  gl_FragColor = vec4(1.0);',
    '}'
  ].join('\n')
};
material.onBeforeCompile(shader, {});
assert.equal(hookCalls, 1, 'the original skin-texture shader hook is retained');
assert.ok(shader.uniforms.skinMap?.value === skinTexture, 'projected/painted skin map uniform is retained');
assert.equal(shader.uniforms.markCount?.value, 3, 'skin mark uniforms are retained');
assert.match(shader.vertexShader, /attribute vec3 restPosition/);
assert.match(shader.vertexShader, /attribute vec4 skinTone/);
assert.match(shader.vertexShader, /varying vec3 vRest/);
assert.match(shader.vertexShader, /attribute vec4 aBone/);
assert.match(shader.vertexShader, /attribute vec4 aWeight/);
assert.match(shader.vertexShader, /blendBones\(\)/);
assert.match(shader.vertexShader, /vec3 transformed = turned\(position \+ aBulge\)/);
assert.match(shader.vertexShader, /vRest = restPosition/);
assert.ok(!shader.vertexShader.includes('\\\\n'),
  'GPU shader source uses real line breaks, not literal backslash-n tokens');
assert.ok(shader.vertexShader.includes('uniform vec4 uBoneQ[1];\\n'),
  'GPU uniforms are inserted as separate GLSL declarations');
assert.match(shader.fragmentShader, /uniform int markCount/);
assert.match(shader.fragmentShader, /uniform sampler2D skinMap/);
assert.equal(material.customProgramCacheKey(), 'skin-procedural|gpu-pose-v2',
  'GPU shader cache key includes the procedural texture variant');

const versionBefore = material.version;
mode = 'full-atlas';
source.color.set(0xffffff);
source.needsUpdate = true;
gpu.syncMaterials();
assert.ok(material.version > versionBefore, 'changing skin texture mode invalidates the GPU material program');
assert.ok(material.color.equals(source.color), 'runtime skin color is synchronized to the GPU material');
assert.equal(material.customProgramCacheKey(), 'skin-full-atlas|gpu-pose-v2',
  'GPU material follows the active skin texture variant');

mode = 'projected-image';
source.needsUpdate = true;
gpu.show(() => true);
assert.equal(material.customProgramCacheKey(), 'skin-projected-image|gpu-pose-v2',
  'showing GPU meshes refreshes the active texture shader key');
assert.equal(posed.visible, true);
gpu.show(null);
assert.equal(posed.visible, false);

const bulgeVersion = posed.geometry.getAttribute('aBulge').version;
gpu.update(new Float32Array(9));
assert.ok(posed.geometry.getAttribute('aBulge').version > bulgeVersion,
  'GPU pose updates still upload bend offsets after texture material sync');
posed.geometry.dispose();
geometry.dispose();
skinTexture.dispose();
material.dispose();
source.dispose();
console.log('GPU pose preserves procedural, projected and painted skin material hooks.');
