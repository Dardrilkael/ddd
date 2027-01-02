import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createFollowers} from '../src/fabric/follow.js';

// A skin tube and a garment just outside it; the links must be the true nearest points.
const ring = (radius, columns, rows) => Array.from({length: columns * rows}, (_, i) => {
  const a = (i % columns) / columns * Math.PI * 2;
  return new THREE.Vector3(radius * Math.cos(a), radius * Math.sin(a), Math.floor(i / columns) * 0.031);
});
const rest = ring(0.5, 101, 90), cloth = [...ring(0.52, 97, 60), new THREE.Vector3(3, -2, 5)];
const geometry = new THREE.BufferGeometry().setFromPoints(cloth);
const garment = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
const followers = createFollowers({THREE, bodyGroup: new THREE.Group(), garments: [garment], rest, allowed: () => true});
const expected = new Set();
for (const p of cloth) {
  rest.map((q, i) => [i, p.distanceToSquared(q)]).sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, 4).forEach(([i]) => expected.add(i));
}
assert.deepEqual([...followers.ids().ids].sort((a, b) => a - b), [...expected].sort((a, b) => a - b),
  'each garment point follows its four nearest skin points');
console.log('Follower tests passed.');
