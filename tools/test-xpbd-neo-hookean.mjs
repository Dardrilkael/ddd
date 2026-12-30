import assert from 'node:assert/strict';
import {solveNeoHookeanXPBD} from '../src/fabric/xpbd-neo-hookean.js';

function solve(initial, dt = 1 / 60) {
  const home = new Float64Array([0, 0, 0, 1, 0, 0]);
  const u = new Float64Array([0, 0, 0, initial - 1, 0, 0]);
  const links = [0, 1, 1];
  const strain = solveNeoHookeanXPBD(u, home, links, dt, 0.2, 5);
  return {u, strain};
}
const stretched = solve(1.4);
assert.ok(Math.abs(stretched.u[3]) < 0.32, 'XPBD meaningfully reduces tensile strain');
const compressed = solve(0.55);
assert.ok(compressed.u[3] > -0.35, 'XPBD meaningfully resists severe compression without inversion');
assert.ok(Number.isFinite(stretched.strain) && Number.isFinite(compressed.strain));
const stable = solve(1.4, 1 / 30);
assert.ok([...stable.u].every(Number.isFinite), 'larger time step remains finite');
const rest = solve(1);
assert.ok(Math.abs(rest.u[3]) < 1e-8, 'rest state remains unchanged');
console.log('XPBD Neo-Hookean tests passed.');
