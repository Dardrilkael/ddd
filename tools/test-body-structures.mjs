import assert from 'node:assert/strict';
import {createBodyStructures} from '../src/fabric/body-structures.js';

function fixture() {
  const rest = [];
  const regions = [];
  const axes = [];
  const edges = [];
  const regionNames = ['thigh', 'knee', 'calf'];
  const cells = [
    [0, 0], [0, 1], [0, 2], [1, 3], [2, 4]
  ];
  for (const [region, zCell] of cells) {
    const base = regions.length;
    for (let k = 0; k < 5; k++) {
      rest.push(0.02, 0.02, zCell * 0.18 + 0.01 + k * 0.01);
      regions.push(region);
      axes.push(0, 0, 1);
      if (k) edges.push(base + k - 1, base + k);
    }
  }
  return {
    rest: Float32Array.from(rest),
    count: regions.length,
    regionOfVertex: Uint8Array.from(regions),
    regionNames,
    edgePairs: edges,
    edgeCount: edges.length / 2,
    fiberAxes: Float32Array.from(axes)
  };
}

const model = fixture();
const structures = createBodyStructures(model);
const metrics = structures.metrics;
assert.ok(metrics.fasciaLinks > 0, 'direction-aligned surface edges create fascia fibers');
assert.ok(metrics.internalNodes >= 5, 'the skin is represented by a compact set of internal masses');
assert.ok(metrics.internalLinks > 0, 'internal masses connect along their regional axis');
assert.ok(metrics.ligamentLinks > 0, 'adjacent anatomical regions receive separate ligament links');
assert.ok(metrics.fasciaLinks <= 12000);
assert.ok(metrics.internalNodes <= 512);
assert.ok(metrics.internalLinks <= 1600);
assert.ok(metrics.ligamentLinks <= 256);

// Fascia transfers tensile force along its precomputed edge direction.
{
  const layer = createBodyStructures(model);
  const displacement = new Float32Array(model.count * 3);
  const velocity = new Float32Array(model.count * 3);
  const awake = new Uint8Array(model.count);
  const b = model.edgePairs[1];
  displacement[b * 3 + 2] = 0.02;
  awake[b] = 1;
  const wake = index => { awake[index] = 1; };
  layer.step(1 / 60, displacement, velocity, awake, wake);
  const a = model.edgePairs[0];
  assert.ok(velocity[a * 3 + 2] > 0, 'the other end is pulled toward the stretched fiber');
  assert.ok(velocity[b * 3 + 2] < 0, 'the stretched endpoint is pulled back');
  layer.reset();
  assert.equal(layer.metrics.internalEnergy, 0);
}

// Internal masses resist skin motion and move in reaction, rather than
// applying a one-way displacement to the rendered skin.
{
  const layer = createBodyStructures({...model, edgePairs: [], edgeCount: 0});
  const displacement = new Float32Array(model.count * 3);
  const velocity = new Float32Array(model.count * 3);
  const awake = new Uint8Array(model.count);
  const anchor = layer.anchorAt(0);
  displacement[anchor * 3] = 0.025;
  awake[anchor] = 1;
  const wake = index => { awake[index] = 1; };
  layer.step(1 / 60, displacement, velocity, awake, wake);
  assert.ok(velocity[anchor * 3] < 0, 'the internal mass pushes back on the skin anchor');
  const internal = layer.internalDisplacementAt(0, [0, 0, 0]);
  assert.ok(internal[0] > 0, 'the internal mass receives the opposite force');
  assert.ok(layer.metrics.activeInternalNodes > 0);
}

// Regional stiffness tuning scales the internal structure independently.
{
  const soft = createBodyStructures({...model, edgePairs: [], edgeCount: 0});
  const firm = createBodyStructures({...model, edgePairs: [], edgeCount: 0});
  const softDisplacement = new Float32Array(model.count * 3);
  const firmDisplacement = new Float32Array(model.count * 3);
  const softVelocity = new Float32Array(model.count * 3);
  const firmVelocity = new Float32Array(model.count * 3);
  const softAwake = new Uint8Array(model.count);
  const firmAwake = new Uint8Array(model.count);
  const anchor = soft.anchorAt(0);
  softDisplacement[anchor * 3] = firmDisplacement[anchor * 3] = 0.02;
  softAwake[anchor] = firmAwake[anchor] = 1;
  soft.tune(new Float32Array([0, 0, 0]), 1);
  firm.tune(new Float32Array([1, 1, 1]), 1);
  soft.step(1 / 60, softDisplacement, softVelocity, softAwake, index => { softAwake[index] = 1; });
  firm.step(1 / 60, firmDisplacement, firmVelocity, firmAwake, index => { firmAwake[index] = 1; });
  assert.ok(firmVelocity[anchor * 3] < softVelocity[anchor * 3],
    'firmer regional structures apply a stronger restoring reaction');
}

// Invalid node queries and malformed construction inputs fail clearly.
assert.throws(() => structures.anchorAt(-1), /outside/);
assert.throws(() => structures.internalDisplacementAt(metrics.internalNodes), /outside/);
assert.throws(() => createBodyStructures({}), /packed rest positions/);

console.log('Body structures: ' + JSON.stringify(metrics));
