import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSoftSkin} from '../src/fabric/soft-skin.js';

// Bending changes the gravity direction. With nothing touching the skin, the
// volume layer must not hold its patch back while the surroundings sag.
function bent(volume) {
  const geometry = new THREE.PlaneGeometry(1, 1, 40, 40);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.name = 'Belly sheet';
  const position = geometry.getAttribute('position'), rest = position.array.slice();
  const skin = createSoftSkin({THREE, meshes: [mesh],
    regionOf: (_, i) => Math.hypot(rest[i * 3], rest[i * 3 + 2]) < 0.3 ? 'abdomen' : 'waist'});
  if (volume) assert.equal(skin.setVolumetric(true, 'abdomen'), true);
  const rotation = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) rotation.set([Math.sin(Math.PI / 6), 0, 0, Math.cos(Math.PI / 6)], i * 4);
  const motion = {points: rest, rotation, parts: [{source: mesh, weld: Int32Array.from({length: position.count}, (_, i) => i)}]};
  for (let i = 0; i < 300; i++) { skin.drive(motion, 1 / 60); skin.step(1 / 60); }
  return {moved: position.array.map((value, i) => value - rest[i])};
}

const off = bent(false).moved, on = bent(true).moved;
const sag = Math.max(...off.map(Math.abs));
const step = Math.max(...off.map((value, i) => Math.abs(value - on[i])));
assert.ok(sag > 0.01, 'the pose did not load the tissue: ' + sag);
assert.ok(step < 0.002, `volume layer distorts a posed body by ${step.toFixed(4)} (sag ${sag.toFixed(4)})`);
console.log('Posed volume checks passed.');
