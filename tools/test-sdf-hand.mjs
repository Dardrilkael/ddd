#!/usr/bin/env node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createSdfHandGeometry, nails as createSdfNails, WRIST_FLANGE, wristFlangeScale} from '../src/fabric/upper-body/sdf-hand.js';
import {bindHand as bindSdfHand, HandMotion} from '../src/fabric/upper-body/sdf-hand-rig.js';

const geometry = createSdfHandGeometry();
const position = geometry.getAttribute('position');
assert.equal(geometry.userData.bodySurface.kind, 'reference-sdf-hand');
assert.deepEqual(geometry.userData.bodySurface.wristFlange, {...WRIST_FLANGE},
  'wrist flange parameters are exposed for inspection');
assert.ok(wristFlangeScale(WRIST_FLANGE.centerY) > 1.13,
  'wrist flange has a clearly raised radial crown');
assert.ok(wristFlangeScale(0.42) < 1.01,
  'wrist flange fades before the forearm attachment plane');
assert.ok(wristFlangeScale(0.10) < 1.001,
  'wrist flange fades into the hand without changing the palm profile');
assert.ok(position.count > 5000, 'SDF hand has a dense extracted surface');
assert.ok(geometry.index.count > 30000 && geometry.index.count % 3 === 0, 'SDF hand has indexed triangles');
assert.ok([...position.array].every(Number.isFinite), 'SDF positions are finite');
assert.ok([...geometry.getAttribute('normal').array].every(Number.isFinite), 'SDF normals are finite');
assert.ok(geometry.boundingBox.max.y <= 0.43, 'SDF wrist is clipped for overlap with the parametric forearm');
assert.ok(geometry.boundingBox.min.y < -5.0, 'SDF surface includes fingertips');

const plateGroup = new THREE.Group();
const plateMaterial = new THREE.MeshBasicMaterial();
const plates = createSdfNails(plateGroup, plateMaterial);
assert.equal(plates.length, 5, 'one nail plate per digit');
const rig = bindSdfHand(geometry, plates);
const rest = new Float32Array(position.array);
const curl = new Float64Array(7);
curl[1] = 1.1;
rig.pose(curl);
assert.ok([...position.array].some((value, index) => Math.abs(value - rest[index]) > 1e-5),
  'reference SDF finger deforms');
assert.ok([...position.array].every(Number.isFinite), 'posed SDF hand remains finite');
assert.ok([...geometry.getAttribute('normal').array].every(Number.isFinite), 'posed SDF normals remain finite');
assert.ok(Math.abs(plates[1].matrix.determinant() - 1) < 1e-6, 'posed nail transform remains rigid');
rig.pose(new Float64Array(7));
assert.deepEqual(Array.from(position.array), Array.from(rest), 'SDF hand resets exactly');

const motion = new HandMotion();
motion.snap(-0.8);
assert.ok(motion.step(1 / 60, null), 'motion impulse advances the hand');
for (let i = 0; i < 90; i++) motion.step(1 / 60, null);
assert.ok(motion.values.every(value => value === 0), 'motion impulse returns to rest');

plates.forEach(plate => plate.geometry.dispose());
geometry.dispose();
plateMaterial.dispose();
console.log('SDF anatomical hand tests passed.');
