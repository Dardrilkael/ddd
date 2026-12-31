import * as THREE from 'three';
import {createTetTissue} from './tet-tissue.js';
import {createBodyDynamics} from './body-dynamics.js';
import {createBodyStructures} from './body-structures.js';
import {createBodyZones} from './body-zones.js';
import {createGravityShape} from './gravity-shape.js';
import {breastVolume} from './breast-volume.js';
import {createSurfaceSettler} from './settle-surface.js';
import {UNITS_PER_METRE} from './body-dynamics.js';

// Hand outline in the tangent plane, [across, up] in scene units (about 4.5 per metre).
const HAND = (() => {
  // Densely sampled, so the contact is one continuous shape and not a row of dots.
  const points = [];
  const line = (x0, y0, x1, y1) => {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.035);
    for (let k = 0; k <= steps; k++) points.push([x0 + (x1 - x0) * k / steps, y0 + (y1 - y0) * k / steps]);
  };
  for (let x = -0.135; x <= 0.136; x += 0.045) line(x, -0.1, x, 0.07);
  for (const x of [-0.135, -0.045, 0.045, 0.135]) line(x, 0.07, x * 1.1, 0.3);
  line(-0.135, -0.07, -0.26, 0.05);
  return points;
})();

/**
 * Soft-body layer for the parametric skin.
 *
 * Every skin vertex carries a displacement from the fitting shape and a
 * velocity. Neighbour coupling spreads a local load across the surface,
 * a shape-memory spring returns the tissue to the fitting shape, and contact
 * targets describe what a fingertip or a garment pushes into it. Vertices
 * sleep as soon as they are back at rest, so untouched skin costs nothing.
 *
 * Each body part has its own tissue (see SKIN_TISSUE): how elastic it is,
 * how stiff, and how long it keeps wobbling once disturbed. Soft parts such
 * as the abdomen yield deeply and jiggle after a press; firm parts such as
 * the knee and foot barely move and settle at once.
 *
 * Positions are only ever written as rest + displacement and normals are
 * tilted from the stitched rest normals, so a settled skin is bit-identical
 * to the rigid fitting surface.
 */

const FIXED_STEP = 1 / 60;
const CONTACT_BLUR = 12;
// Share of the velocity difference to the neighbours removed each step. Flesh
// moves as a mass; this damps the fine ripples that make a surface look rubbery.
const VISCOSITY = 0.3;
const MAX_SUBSTEPS = 4;
const GRID_CELL = 0.05;
const STITCH_TOLERANCE = 1e-5;
const BASE_PRESS_RADIUS = 0.085;
const PRESS_RAMP = 0.09;
const RIM_PEAK = 1.3;
const REGION_LIMIT = 2.1;
const GRIP = 1200;
// Tissue gives way easily when pushed in, but skin resists being stretched
// back out past the rest shape. A rebound is therefore shorter and quicker
// than the dent that caused it, instead of ballooning outward.
const REBOUND_STIFFNESS = 6;
const REBOUND_ROOM = 0.002;
const MAX_SHEAR = 0.02;
const SHEAR_GAIN = 0.9;
const LOAD_MARGIN = 0.002;
const SLEEP_DISPLACEMENT_SQ = 1e-4 * 1e-4;
const SLEEP_VELOCITY_SQ = 2e-3 * 2e-3;
const SETTLED = 5e-5; // displacement change too small to redraw
const WAKE_DISPLACEMENT_SQ = 0.002 * 0.002;
// Progressive tissue hardening: the cubic term reaches 1.5x the linear
// restoring force at the configured maximum dent, without changing damping.
const NONLINEAR_STIFFENING = 1.5;
// Physics behind the 0..1 tissue scales. RESTORE_RANGE is read at the
// stiffness scale (firm tissue pushes back hardest); TENSION_RANGE and
// DEPTH_RANGE are read at the elasticity scale (firm tissue is tightly
// coupled and dents only a little).
const RESTORE_RANGE = [120, 900];
const TENSION_RANGE = [680, 140];
const DEPTH_RANGE = [0.08, 0.62];
// Damping ratio of tissue that never bounces and tissue that bounces a lot.
const DAMPING_RANGE = [0.62, 0.22];
// Neighbour passes that blend tissue across the boundary between two parts.
const TISSUE_SMOOTHING = 3;
// Height of the skirt waistband above the pelvis anchor, where the legs end,
// and how far below it the seat reaches on the back of the body.
const BAND_HEIGHT = 0.1;
const SEAT_DEPTH = 1.15;
export const DEFAULT_FIRMNESS = 55;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

/**
 * Tissue of each body part. All three scales run from 0 to 1: `elasticity`
 * is how far and how widely a part yields under a load, `stiffness` is how
 * hard it pushes back, and `bounce` is how long it keeps wobbling once let go.
 */
export const SKIN_TISSUE = {
  abdomen: {elasticity: 0.95, stiffness: 0.2, bounce: 0.8},
  bust: {elasticity: 0.85, stiffness: 0.22, bounce: 0.9},
  hips: {elasticity: 0.9, stiffness: 0.28, bounce: 0.85},
  thigh: {elasticity: 0.8, stiffness: 0.38, bounce: 0.7},
  calf: {elasticity: 0.55, stiffness: 0.6, bounce: 0.75},
  waist: {elasticity: 0.6, stiffness: 0.45, bounce: 0.5},
  back: {elasticity: 0.35, stiffness: 0.7, bounce: 0.2},
  chest: {elasticity: 0.3, stiffness: 0.72, bounce: 0.15},
  arm: {elasticity: 0.45, stiffness: 0.55, bounce: 0.35},
  shoulder: {elasticity: 0.34, stiffness: 0.72, bounce: 0.16},
  upperArm: {elasticity: 0.46, stiffness: 0.58, bounce: 0.3},
  elbow: {elasticity: 0.2, stiffness: 0.88, bounce: 0.08},
  forearm: {elasticity: 0.28, stiffness: 0.78, bounce: 0.14},
  wrist: {elasticity: 0.14, stiffness: 0.92, bounce: 0.05},
  neck: {elasticity: 0.22, stiffness: 0.82, bounce: 0.08},
  knee: {elasticity: 0.15, stiffness: 0.9, bounce: 0.08},
  ankle: {elasticity: 0.18, stiffness: 0.88, bounce: 0.1},
  foot: {elasticity: 0.1, stiffness: 0.95, bounce: 0.04}
};
const TISSUE_NAMES = Object.keys(SKIN_TISSUE);
const TISSUE_KEYS = ['elasticity', 'stiffness', 'bounce'];

/** Dimensionless cubic hardening factor for the local tissue spring. */
export function nonlinearResistanceScale(displacementSq, maxDepth) {
  if (!(maxDepth > 0) || !(displacementSq > 0)) return 1;
  const strain = Math.min(2, Math.sqrt(displacementSq) / maxDepth);
  return 1 + NONLINEAR_STIFFENING * strain * strain;
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Normalised dent and raised-rim profiles around a contact, x = distance / radius.
const dentProfile = x => Math.exp(-2 * x * x);
function rimProfile(x) {
  const t = x / RIM_PEAK;
  return t * t * Math.exp(2 * (1 - t));
}
const regionWindow = x => 1 - smoothstep(1.5, REGION_LIMIT, x);

/**
 * How the 0..100 Skin firmness setting scales every body part. The default
 * leaves the parts exactly as listed in SKIN_TISSUE; moving it makes all
 * tissue stiffer or softer while keeping the differences between parts.
 */
export function softSkinTissue(firmness = DEFAULT_FIRMNESS) {
  const value = Number.isFinite(Number(firmness)) ? Number(firmness) : DEFAULT_FIRMNESS;
  const setting = clamp(value, 0, 100);
  const stiffnessScale = 0.2 + 0.8 * (setting / DEFAULT_FIRMNESS) ** 1.3;
  return {
    firmness: setting,
    softness: 1 - setting / 100,
    stiffnessScale,
    depthScale: 1 / (0.4 + 0.6 * stiffnessScale)
  };
}

/**
 * Convert upper-body rig landmarks into a one-dimensional arm coordinate.
 * The upper-body mesh mirrors its left arm around X, so the profile uses
 * absolute X while retaining the right-arm reference frame.
 */
function buildArmProfile(surface) {
  const landmarks = surface?.landmarks;
  const origin = landmarks?.shoulderOrigin;
  const axis = landmarks?.armAxis;
  const elbow = landmarks?.elbow;
  const wrist = landmarks?.wrist;
  const vectors = [origin, axis, elbow, wrist];
  if (!vectors.every(value => Array.isArray(value) && value.length >= 3
      && value.slice(0, 3).every(Number.isFinite))) return null;
  const axisLength = Math.hypot(axis[0], axis[1], axis[2]);
  if (axisLength < 1e-8) return null;
  const direction = [Math.abs(axis[0]) / axisLength, axis[1] / axisLength, axis[2] / axisLength];
  const start = [Math.abs(origin[0]), origin[1], origin[2]];
  const along = point => (Math.abs(point[0]) - start[0]) * direction[0]
    + (point[1] - start[1]) * direction[1] + (point[2] - start[2]) * direction[2];
  const elbowDistance = along(elbow);
  const wristDistance = along(wrist);
  if (!(elbowDistance > 0) || !(wristDistance > elbowDistance)) return null;
  return {start, direction, elbowDistance, wristDistance};
}

/** Assign different mechanics along the shoulder-to-wrist rig chain. */
function classifyArmTissue(x, y, z, profile) {
  if (!profile) return 'arm';
  const along = (Math.abs(x) - profile.start[0]) * profile.direction[0]
    + (y - profile.start[1]) * profile.direction[1]
    + (z - profile.start[2]) * profile.direction[2];
  const shoulderEnd = profile.elbowDistance * 0.18;
  const elbowHalfWidth = Math.min(0.05, profile.elbowDistance * 0.12);
  if (along < shoulderEnd) return 'shoulder';
  if (along < profile.elbowDistance - elbowHalfWidth) return 'upperArm';
  if (along <= profile.elbowDistance + elbowHalfWidth) return 'elbow';
  if (along < profile.wristDistance - 0.035) return 'forearm';
  return 'wrist';
}

/**
 * Name the body part a skin vertex belongs to. Legs use rig landmarks;
 * the upper torso uses its shoulder origin to separate the shoulder girdle
 * and neck; the front/back split distinguishes abdominal, chest and back tissue.
 */
function classifyTissue(x, y, z, front, landmarks, footMesh, surface) {
  if (surface?.kind === 'neck-cap') return 'neck';
  const {ankleZ, kneeZ, bandZ, topZ} = landmarks;
  if (footMesh || z < ankleZ - 0.06) return 'foot';
  if (z < ankleZ + 0.14) return 'ankle';
  if (z < kneeZ - 0.17) return 'calf';
  if (z < kneeZ + 0.17) return 'knee';
  const shoulder = surface?.kind === 'upper-body' ? surface.landmarks?.shoulderOrigin : null;
  if (Array.isArray(shoulder) && shoulder.length >= 3 && shoulder.every(Number.isFinite)) {
    const lateral = Math.abs(x);
    const shoulderLateral = Math.abs(shoulder[0]);
    if (Math.abs(z - shoulder[2]) < 0.11
        && lateral > shoulderLateral * 0.62 && lateral < shoulderLateral * 1.55) return 'shoulder';
    if (z > shoulder[2] + 0.045 && z <= topZ + 0.015
        && lateral < shoulderLateral * 0.48) return 'neck';
  }
  const back = front < -0.3;
  const forward = front > 0.3;
  if (z < bandZ) return back && z > bandZ - SEAT_DEPTH ? 'hips' : 'thigh';
  const height = (z - bandZ) / Math.max(topZ - bandZ, 1e-3);
  if (height < 0.05) return back ? 'hips' : 'waist';
  if (back) return 'back';
  if (height < 0.42) return forward ? 'abdomen' : 'waist';
  if (height < 0.8) return forward ? 'bust' : 'waist';
  return 'chest';
}

/**
 * Heights that separate the body parts, in the space of the skin meshes.
 * Knee and ankle heights come from the rig; without one they are estimated
 * from the lowest skin point, as on a normally proportioned leg.
 */
function findLandmarks(meshes, rest, count, rig) {
  const parent = meshes[0].parent;
  parent?.updateWorldMatrix?.(true, false);
  const jointHeight = name => {
    const pivot = rig?.jointRegistry?.get(name)?.pivot;
    if (!pivot) return null;
    pivot.updateWorldMatrix(true, false);
    const world = pivot.getWorldPosition(new THREE.Vector3());
    return parent ? parent.worldToLocal(world).z : world.z;
  };
  const average = (left, right) => left === null && right === null ? null : ((left ?? 0) + (right ?? 0)) / 2;
  const pelvisZ = jointHeight('Pelvis') ?? 0;
  let lowest = Infinity;
  let top = -Infinity;
  for (let i = 0; i < count; i++) {
    lowest = Math.min(lowest, rest[i * 3 + 2]);
    top = Math.max(top, rest[i * 3 + 2]);
  }
  return {
    ankleZ: average(jointHeight('Left ankle'), jointHeight('Right ankle')) ?? lowest + 0.12,
    kneeZ: average(jointHeight('Left knee'), jointHeight('Right knee')) ?? lerp(lowest, pelvisZ, 0.64),
    bandZ: pelvisZ + BAND_HEIGHT,
    topZ: top
  };
}

/**
 * Unique undirected edges of an indexed geometry, appended to `out` as global
 * vertex pairs. Written in place: a full-size skin has far too many edges for
 * an argument spread.
 */
function collectEdges(geometry, base, out) {
  const index = geometry.index.array;
  const count = geometry.getAttribute('position').count;
  const keys = new Float64Array(index.length);
  let used = 0;
  for (let i = 0; i < index.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = index[i + e];
      const b = index[i + (e + 1) % 3];
      if (a !== b) keys[used++] = a < b ? a * count + b : b * count + a;
    }
  }
  keys.sort();
  let previous = -1;
  for (let i = keys.length - used; i < keys.length; i++) {
    const key = keys[i];
    if (key === previous) continue;
    previous = key;
    out.push(base + Math.floor(key / count), base + key % count);
  }
}

/** Uniform grid over rest positions for region lookups and seam stitching. */
function buildPointGrid(positions, count, cell) {
  const min = {x: Infinity, y: Infinity, z: Infinity};
  const max = {x: -Infinity, y: -Infinity, z: -Infinity};
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    min.x = Math.min(min.x, positions[o]); min.y = Math.min(min.y, positions[o + 1]); min.z = Math.min(min.z, positions[o + 2]);
    max.x = Math.max(max.x, positions[o]); max.y = Math.max(max.y, positions[o + 1]); max.z = Math.max(max.z, positions[o + 2]);
  }
  for (const axis of ['x', 'y', 'z']) {
    min[axis] -= cell;
    max[axis] += cell;
  }
  const nx = Math.max(1, Math.ceil((max.x - min.x) / cell));
  const ny = Math.max(1, Math.ceil((max.y - min.y) / cell));
  const nz = Math.max(1, Math.ceil((max.z - min.z) / cell));
  const cellIndex = (x, y, z) => clamp(Math.floor((x - min.x) / cell), 0, nx - 1)
    + clamp(Math.floor((y - min.y) / cell), 0, ny - 1) * nx
    + clamp(Math.floor((z - min.z) / cell), 0, nz - 1) * nx * ny;
  const cells = nx * ny * nz;
  const start = new Int32Array(cells + 1);
  for (let i = 0; i < count; i++) start[cellIndex(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]) + 1]++;
  for (let c = 1; c < start.length; c++) start[c] += start[c - 1];
  const items = new Int32Array(count);
  const cursor = start.slice(0, cells);
  for (let i = 0; i < count; i++) items[cursor[cellIndex(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])]++] = i;
  return {cell, min, nx, ny, nz, start, items, cellIndex};
}

/** Call visit(vertex, distance) for every rest position within radius of center. */
function collectRegion(grid, positions, center, radius, visit) {
  const {cell, min, nx, ny, nz, start, items} = grid;
  const span = Math.ceil(radius / cell);
  const cx = Math.floor((center.x - min.x) / cell);
  const cy = Math.floor((center.y - min.y) / cell);
  const cz = Math.floor((center.z - min.z) / cell);
  const radiusSq = radius * radius;
  for (let dz = -span; dz <= span; dz++) {
    const z = cz + dz;
    if (z < 0 || z >= nz) continue;
    for (let dy = -span; dy <= span; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= ny) continue;
      for (let dx = -span; dx <= span; dx++) {
        const x = cx + dx;
        if (x < 0 || x >= nx) continue;
        const c = x + y * nx + z * nx * ny;
        for (let p = start[c]; p < start[c + 1]; p++) {
          const index = items[p];
          const o = index * 3;
          const ddx = positions[o] - center.x;
          const ddy = positions[o + 1] - center.y;
          const ddz = positions[o + 2] - center.z;
          const distanceSq = ddx * ddx + ddy * ddy + ddz * ddz;
          if (distanceSq <= radiusSq) visit(index, Math.sqrt(distanceSq));
        }
      }
    }
  }
}

/**
 * Link vertices that different skin meshes share at an attachment boundary,
 * so a load applied on one mesh crosses the seam instead of tearing it open.
 * The pairs are appended to `out`.
 */
function collectStitches(grid, positions, count, out) {
  const {cell, min, nx, ny, nz, start, items} = grid;
  const toleranceSq = STITCH_TOLERANCE * STITCH_TOLERANCE;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const cx = Math.floor((positions[o] - min.x) / cell);
    const cy = Math.floor((positions[o + 1] - min.y) / cell);
    const cz = Math.floor((positions[o + 2] - min.z) / cell);
    for (let dz = -1; dz <= 1; dz++) {
      const z = cz + dz;
      if (z < 0 || z >= nz) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= ny) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const x = cx + dx;
          if (x < 0 || x >= nx) continue;
          const c = x + y * nx + z * nx * ny;
          for (let p = start[c]; p < start[c + 1]; p++) {
            const j = items[p];
            if (j <= i) continue;
            const q = j * 3;
            const ex = positions[q] - positions[o];
            const ey = positions[q + 1] - positions[o + 1];
            const ez = positions[q + 2] - positions[o + 2];
            if (ex * ex + ey * ey + ez * ez <= toleranceSq) out.push(i, j);
          }
        }
      }
    }
  }
}

export function createSoftSkin({
  THREE: Three = THREE,
  meshes,
  rig = null,
  firmness = DEFAULT_FIRMNESS,
  maxDepth = 0.05,
  maxBulge = 0.004,
  baseRadius = BASE_PRESS_RADIUS,
  regionOf = null
} = {}) {
  if (!Array.isArray(meshes) || !meshes.length) {
    throw new Error('The soft skin requires at least one indexed skin mesh.');
  }
  if (!(maxDepth > 0) || !(maxBulge >= 0) || !(baseRadius > 0)) {
    throw new Error('The soft skin needs a positive depth, a non-negative bulge and a positive radius.');
  }
  const slots = [];
  const slotIndex = new Uint16Array(meshes.reduce((sum, mesh) => sum + mesh.geometry.getAttribute('position').count, 0));
  let vertexCount = 0;
  for (const mesh of meshes) {
    const geometry = mesh?.geometry;
    const position = geometry?.getAttribute?.('position');
    const normal = geometry?.getAttribute?.('normal');
    if (!position || !normal || normal.count !== position.count || !geometry.index) {
      throw new Error('The soft skin requires indexed skin meshes with positions and normals: '
        + (mesh?.name ?? 'unnamed mesh'));
    }
    slots.push({
      mesh, geometry, position, normal, base: vertexCount, count: position.count,
      armProfile: buildArmProfile(geometry.userData?.bodySurface)
    });
    slotIndex.fill(slots.length - 1, vertexCount, vertexCount + position.count);
    vertexCount += position.count;
  }
  const slotOf = new Map(slots.map(slot => [slot.mesh, slot]));
  // Arms hang beside the trunk and legs, so height alone cannot name their tissue.
  const armMask = new Uint8Array(vertexCount);
  for (const slot of slots) {
    const armStart = slot.geometry.userData?.bodySurface?.armStart;
    if (armStart !== undefined) armMask.fill(1, slot.base + armStart, slot.base + slot.count);
  }

  const rest = new Float32Array(vertexCount * 3);
  const restNormal = new Float32Array(vertexCount * 3);
  const displacement = new Float32Array(vertexCount * 3);
  const velocity = new Float32Array(vertexCount * 3);
  const pressTarget = new Float32Array(vertexCount * 3);
  const pressWeight = new Float32Array(vertexCount);
  // Per vertex, the deepest push, highest rim and the drag of the deepest push
  // among all presses, so that one contact cannot erase another.
  const pressDepth = new Float32Array(vertexCount);
  const pressRim = new Float32Array(vertexCount);
  const pressDrag = new Float32Array(vertexCount);
  const pressShear = new Float32Array(vertexCount * 3);
  const loadTarget = new Float32Array(vertexCount * 3);
  const loadWeight = new Float32Array(vertexCount);
  // Deepest garment push per vertex along its rest normal; loads never add up.
  const loadDepth = new Float32Array(vertexCount);
  const awake = new Uint8Array(vertexCount);
  const awakeList = new Int32Array(vertexCount);
  const pressMark = new Uint8Array(vertexCount);
  const loadMark = new Uint8Array(vertexCount);
  for (const slot of slots) {
    rest.set(slot.position.array, slot.base * 3);
    restNormal.set(slot.normal.array, slot.base * 3);
  }

  // Adjacency: mesh edges plus the links between coincident seam vertices.
  const links = [];
  for (const slot of slots) collectEdges(slot.geometry, slot.base, links);
  const edgeCount = links.length / 2;
  collectStitches(buildPointGrid(rest, vertexCount, GRID_CELL), rest, vertexCount, links);
  const linkCount = links.length / 2;
  const neighbourStart = new Int32Array(vertexCount + 1);
  for (let i = 0; i < links.length; i += 2) {
    neighbourStart[links[i] + 1]++;
    neighbourStart[links[i + 1] + 1]++;
  }
  for (let i = 1; i < neighbourStart.length; i++) neighbourStart[i] += neighbourStart[i - 1];
  const neighbour = new Int32Array(links.length);
  const cursor = neighbourStart.slice(0, vertexCount);
  for (let i = 0; i < links.length; i += 2) {
    neighbour[cursor[links[i]]++] = links[i + 1];
    neighbour[cursor[links[i + 1]]++] = links[i];
  }
  const grid = buildPointGrid(rest, vertexCount, GRID_CELL);

  let tissue = softSkinTissue(firmness);
  let elasticityMultiplier = 1;
  let awakeCount = 0;
  let accumulator = 0;
  let pressSerial = 0;
  let disposed = false;
  let maxDisplacement = 0;
  const presses = [];
  const pressTouched = [];
  const loadTouched = [];
  const retired = [];
  const retiredMark = new Uint8Array(vertexCount);
  const slotDirty = slots.map(() => false); // position + normal upload after local deformation
  const slotPositionDirty = slots.map(() => false); // position-only upload after bulk dynamics
  const point = new Three.Vector3();

  // --- Tissue of each vertex ------------------------------------------------------
  // Normalised scales per vertex, blended over a few edges where two parts
  // meet, and the physics derived from them for the current firmness.
  const tissueTable = Object.fromEntries(TISSUE_NAMES.map(name => [name, {...SKIN_TISSUE[name]}]));
  const regionOfVertex = new Uint8Array(vertexCount);
  const scales = TISSUE_KEYS.map(() => new Float32Array(vertexCount));
  const restoreOf = new Float32Array(vertexCount);
  const tensionOf = new Float32Array(vertexCount);
  const dampingOf = new Float32Array(vertexCount);
  const depthScaleOf = new Float32Array(vertexCount);
  const radiusScaleOf = new Float32Array(vertexCount);
  const bulgeOf = new Float32Array(vertexCount);
  const outwardLimit = new Float32Array(vertexCount);
  const regionCounts = {};
  const landmarks = findLandmarks(meshes, rest, vertexCount, rig);

  /** Replace each value with the mean over its vertex and the neighbours. */
  function smoothField(field) {
    const next = new Float32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      let sum = field[i];
      let degree = 1;
      for (let p = neighbourStart[i]; p < neighbourStart[i + 1]; p++) {
        sum += field[neighbour[p]];
        degree++;
      }
      next[i] = sum / degree;
    }
    field.set(next);
  }

  function assignTissue() {
    for (const name of TISSUE_NAMES) regionCounts[name] = 0;
    for (const slot of slots) {
      const footMesh = slot.mesh.userData?.bodySurface?.kind === 'provided-foot-asset';
      for (let local = 0; local < slot.count; local++) {
        const index = slot.base + local;
        const o = index * 3;
        const name = regionOf ? regionOf(slot.mesh, local)
          : armMask[index]
            ? classifyArmTissue(rest[o], rest[o + 1], rest[o + 2], slot.armProfile)
            : classifyTissue(rest[o], rest[o + 1], rest[o + 2], restNormal[o + 1],
              landmarks, footMesh, slot.geometry.userData?.bodySurface);
        const id = TISSUE_NAMES.indexOf(name);
        if (id < 0) throw new RangeError('Unknown skin tissue region: ' + name);
        regionOfVertex[index] = id;
        regionCounts[name]++;
        for (let k = 0; k < TISSUE_KEYS.length; k++) scales[k][index] = tissueTable[name][TISSUE_KEYS[k]];
      }
    }
    for (let pass = 0; pass < TISSUE_SMOOTHING; pass++) for (const field of scales) smoothField(field);
    rebuildTissue();
  }

  /** Derive the physics of every vertex from its tissue and the firmness setting. */
  function rebuildTissue() {
    const coupling = 0.5 + 0.5 * tissue.stiffnessScale;
    for (let i = 0; i < vertexCount; i++) {
      const restore = lerp(...RESTORE_RANGE, scales[1][i]) * tissue.stiffnessScale;
      restoreOf[i] = restore;
      const elasticity = clamp(scales[0][i] * elasticityMultiplier, 0, 1);
      tensionOf[i] = lerp(...TENSION_RANGE, elasticity) * coupling;
      depthScaleOf[i] = lerp(...DEPTH_RANGE, elasticity) * tissue.depthScale;
      radiusScaleOf[i] = lerp(0.8, 1.35, elasticity);
      bulgeOf[i] = lerp(0.08, 0.34, elasticity);
      // Damping per fixed step: firm tissue settles at once, bouncy tissue rings.
      const ratio = lerp(...DAMPING_RANGE, scales[2][i]);
      dampingOf[i] = Math.exp(-2 * ratio * Math.sqrt(restore) * FIXED_STEP);
      outwardLimit[i] = maxBulge + REBOUND_ROOM * scales[2][i];
    }
    // Presses take their size from the tissue under them.
    for (const press of presses) press.builtRadius = 0;
  }

  assignTissue();

  // Fiber directions are authored once from each region's anatomical axis.
  // The mirrored arm uses the opposite X direction on the left side.
  const fiberAxes = new Float32Array(vertexCount * 3);
  for (const slot of slots) {
    const direction = slot.armProfile?.direction;
    for (let local = 0; local < slot.count; local++) {
      const index = slot.base + local, o = index * 3;
      const name = TISSUE_NAMES[regionOfVertex[index]];
      if (direction && ['arm', 'shoulder', 'upperArm', 'elbow', 'forearm', 'wrist'].includes(name)) {
        const side = rest[o] < 0 ? -1 : 1;
        fiberAxes[o] = direction[0] * side;
        fiberAxes[o + 1] = direction[1];
        fiberAxes[o + 2] = direction[2];
      } else {
        // The torso and lower limbs use their longitudinal (Z-up) axis.
        fiberAxes[o + 2] = 1;
      }
    }
  }
  const structures = createBodyStructures({
    rest,
    count: vertexCount,
    regionOfVertex,
    regionNames: TISSUE_NAMES,
    edgePairs: links,
    edgeCount,
    fiberAxes
  });
  const structureStiffness = new Float32Array(TISSUE_NAMES.length);
  function tuneStructures() {
    for (let i = 0; i < TISSUE_NAMES.length; i++) {
      structureStiffness[i] = tissueTable[TISSUE_NAMES[i]].stiffness;
    }
    structures.tune(structureStiffness, tissue.stiffnessScale, elasticityMultiplier);
  }
  tuneStructures();

  // Whole-body momentum, layered under the fine press and garment response.
  const dynamics = createBodyDynamics(rest, vertexCount, i => TISSUE_NAMES[regionOfVertex[i]],
    neighbourStart, neighbour);
  dynamics.tune(tissue.stiffnessScale, elasticityMultiplier);
  // Momentum and volume offsets on top of the per-vertex layer.
  const bulk = new Float32Array(vertexCount * 3);
  // Displacement each vertex was last written with, to skip settled ones.
  const written = new Float32Array(vertexCount * 3);
  const offset = [0, 0, 0];
  let dynamicsShown = false;
  const gravity = createGravityShape({rest, restNormal, slots, excluded: armMask, edges: links});
  const gravityKick = [0, 0, 0], gravityPull = [0, 0, 0];
  const surface = createSurfaceSettler({slots, rest, restNormal, edges: links});
  let surfaceMoved = false;

  function stepGravity(dt) {
    if (!gravity.vertices.length) return;
    dynamics.motionAt(gravity.vertices, gravityKick, gravityPull);
    // A volume that owns the breasts gives them their weight, so the shape
    // eases away instead of adding to it.
    const owned = volumeOn.has('breast') ? 0 : 1;
    gravity.step(gravityPull.map(v => owned * v / (9.81 * UNITS_PER_METRE)), dt);
  }

  /** Visit vertices by distance walked along the surface from the seed vertices. */
  function geodesic(seeds, limit, visit) {
    const best = new Map(), heap = [];
    const push = (d, i) => {
      if (d >= limit || d >= (best.get(i) ?? Infinity)) return;
      best.set(i, d);
      let c = heap.push([d, i]) - 1;
      for (let up; c && heap[up = (c - 1) >> 1][0] > d; c = up) [heap[c], heap[up]] = [heap[up], heap[c]];
    };
    for (const seed of seeds) push(0, seed);
    while (heap.length) {
      const [d, i] = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let c = 0, n; (n = 2 * c + 1) < heap.length; c = n) {
          if (n + 1 < heap.length && heap[n + 1][0] < heap[n][0]) n++;
          if (heap[c][0] <= heap[n][0]) break;
          [heap[c], heap[n]] = [heap[n], heap[c]];
        }
      }
      if (d > best.get(i)) continue;
      visit(i, d);
      for (let p = neighbourStart[i]; p < neighbourStart[i + 1]; p++) {
        const j = neighbour[p];
        push(d + Math.hypot(rest[j * 3] - rest[i * 3], rest[j * 3 + 1] - rest[i * 3 + 1],
          rest[j * 3 + 2] - rest[i * 3 + 2]), j);
      }
    }
  }
  const bodyInfo = slots.map(slot => slot.geometry.userData?.bodySurface)
    .find(info => info?.stature && Number.isFinite(info.floorZ));
  const zones = createBodyZones({rest, restNormal, displacement, count: vertexCount, geodesic,
    floorZ: bodyInfo?.floorZ, stature: bodyInfo?.stature, excluded: armMask});

  function handSeeds(press) {
    const normal = press.direction.clone().negate();
    const up = new Three.Vector3(0, 0, 1).addScaledVector(normal, -normal.z).normalize();
    const across = new Three.Vector3().crossVectors(up, normal);
    return HAND.map(([x, y]) => snapToRest(
      press.center.clone().addScaledVector(across, x).addScaledVector(up, y), press.direction))
      .filter(i => i >= 0);
  }

  function writeDynamics() {
    // The momentum field is smooth over centimetres, so it moves positions and
    // keeps the normals; only dented vertices pay for a refit.
    // GPU-pose meshes share these source BufferAttributes. Upload the position
    // arrays even when no press woke a vertex and therefore no normal was refit.
    slotPositionDirty.fill(true);
    const swelling = zones.active;
    for (let i = 0; i < vertexCount; i++) {
      dynamics.offset(i, offset);
      if (swelling) zones.offset(i, offset);
      const o = i * 3;
      for (let k = 0; k < 3; k++) bulk[o + k] = offset[k] + gravity.offsets[o + k];
      if (awake[i]) { writeVertex(i, true); continue; }
      const slot = slots[slotIndex[i]], w = (i - slot.base) * 3, out = slot.position.array;
      for (let k = 0; k < 3; k++) out[w + k] = rest[o + k] + displacement[o + k] + bulk[o + k];
    }
  }

  function wake(index) {
    if (awake[index]) return;
    awake[index] = 1;
    awakeList[awakeCount++] = index;
  }

  function markRetired(index) {
    if (retiredMark[index]) return;
    retiredMark[index] = 1;
    retired.push(index);
  }

  /**
   * A pointer hit lands on the dented surface. Move the contact centre back to
   * the rest shape along its own direction, so the dent does not feed on itself.
   * Returns the nearest rest vertex, whose tissue sizes the press.
   */
  function snapToRest(center, direction) {
    let nearest = -1;
    let nearestDistance = Infinity;
    collectRegion(grid, rest, center, GRID_CELL * 2, (index, distance) => {
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    });
    if (nearest < 0) return -1;
    const o = nearest * 3;
    const along = (rest[o] - center.x) * direction.x + (rest[o + 1] - center.y) * direction.y
      + (rest[o + 2] - center.z) * direction.z;
    center.addScaledVector(direction, along);
    return nearest;
  }

  /** Press size multiplier of the tissue around one vertex (1 when unknown). */
  function radiusScaleAt(index) {
    return index >= 0 ? radiusScaleOf[index] : 1;
  }

  function buildRegion(press) {
    const indices = [];
    const dent = [];
    const rim = [];
    const weight = [];
    const inward = press.direction;
    const seeds = press.hand ? handSeeds(press) : [snapToRest(press.center.clone(), inward)].filter(i => i >= 0);
    geodesic(seeds, press.radius * REGION_LIMIT, (index, distance) => {
      const x = distance / press.radius;
      if (x >= REGION_LIMIT) return;
      // Tissue on the far side of a limb faces away from the load and stays put.
      const o = index * 3;
      const facing = clamp(-(restNormal[o] * inward.x + restNormal[o + 1] * inward.y + restNormal[o + 2] * inward.z), 0, 1);
      if (facing <= 0) return;
      const window = regionWindow(x);
      indices.push(index);
      dent.push(dentProfile(x) * facing);
      rim.push(rimProfile(x) * window * facing);
      weight.push(window * facing);
    });
    // Soft tissue spreads pressure: blur the contact so no ridge or dimple is left.
    const slotAt = new Map(indices.map((index, k) => [index, k]));
    for (const field of press.hand ? [dent, rim, weight] : []) {
      for (let pass = 0; pass < CONTACT_BLUR; pass++) {
        const source = field.slice();
        indices.forEach((index, k) => {
          let sum = source[k], n = 1;
          for (let p = neighbourStart[index]; p < neighbourStart[index + 1]; p++) {
            const other = slotAt.get(neighbour[p]);
            if (other !== undefined) { sum += source[other]; n++; }
          }
          field[k] = sum / n;
        });
      }
    }
    press.vertices = Int32Array.from(indices);
    press.dent = Float32Array.from(dent);
    press.rim = Float32Array.from(rim);
    press.weight = Float32Array.from(weight);
    press.builtCenter.copy(press.center);
    press.builtRadius = press.radius;
  }

  function clearPressTargets() {
    for (const index of pressTouched) {
      pressWeight[index] = 0;
      pressDepth[index] = 0;
      pressRim[index] = 0;
      pressDrag[index] = 0;
      pressShear.fill(0, index * 3, index * 3 + 3);
      pressTarget[index * 3] = 0;
      pressTarget[index * 3 + 1] = 0;
      pressTarget[index * 3 + 2] = 0;
      pressMark[index] = 0;
    }
    pressTouched.length = 0;
  }

  function applyPresses(dt) {
    clearPressTargets();
    const shearDecay = Math.exp(-dt * 14);
    for (const press of presses) {
      press.age += dt;
      press.radius = baseRadius * radiusScaleAt(press.tissueIndex) * press.radiusScale;
      if (press.center.distanceToSquared(press.builtCenter) > (0.2 * press.radius) ** 2
          || press.radius !== press.builtRadius) buildRegion(press);
      const depth = maxDepth * press.strength * (1 - Math.exp(-press.age / PRESS_RAMP));
      press.shear.multiplyScalar(shearDecay);
      for (let k = 0; k < press.vertices.length; k++) {
        const index = press.vertices[k];
        const o = index * 3;
        const dent = press.dent[k];
        const scalar = depth * depthScaleOf[index] * (bulgeOf[index] * press.rim[k] - dent);
        if (!pressMark[index]) {
          pressMark[index] = 1;
          pressTouched.push(index);
        }
        pressDepth[index] = Math.min(pressDepth[index], scalar);
        pressRim[index] = Math.max(pressRim[index], scalar);
        if (dent > pressDrag[index]) {
          pressDrag[index] = dent;
          pressShear[o] = press.shear.x * dent;
          pressShear[o + 1] = press.shear.y * dent;
          pressShear[o + 2] = press.shear.z * dent;
        }
        pressWeight[index] = Math.max(pressWeight[index], press.weight[k]);
        wake(index);
      }
    }
    for (const index of pressTouched) {
      const o = index * 3;
      // For a single press one of the two terms is zero.
      const scalar = pressDepth[index] + pressRim[index];
      for (let k = 0; k < 3; k++) pressTarget[o + k] = restNormal[o + k] * scalar + pressShear[o + k];
    }
  }

  function integrate(dt) {
    let kept = 0;
    for (let k = 0; k < awakeCount; k++) {
      const index = awakeList[k];
      const o = index * 3;
      const dx = displacement[o];
      const dy = displacement[o + 1];
      const dz = displacement[o + 2];
      const nx = restNormal[o];
      const ny = restNormal[o + 1];
      const nz = restNormal[o + 2];
      // Tissue pushed in gives way; tissue pulled back out past its rest shape
      // is held far more firmly, so a rebound stays short.
      const deformationSq = dx * dx + dy * dy + dz * dz;
      const nonlinear = nonlinearResistanceScale(deformationSq, maxDepth);
      const restore = (dx * nx + dy * ny + dz * nz > 0
        ? restoreOf[index] * REBOUND_STIFFNESS
        : restoreOf[index]) * nonlinear;
      const tension = tensionOf[index];
      const damping = dampingOf[index];
      let meanX = 0;
      let meanY = 0;
      let meanZ = 0;
      const end = neighbourStart[index + 1];
      for (let p = neighbourStart[index]; p < end; p++) {
        const q = neighbour[p] * 3;
        meanX += displacement[q];
        meanY += displacement[q + 1];
        meanZ += displacement[q + 2];
      }
      const degree = end - neighbourStart[index];
      const weight = Math.min(1, pressWeight[index] + loadWeight[index]);
      const grip = GRIP * weight;
      let ax = -restore * dx;
      let ay = -restore * dy;
      let az = -restore * dz;
      if (degree) {
        ax += tension * (meanX / degree - dx);
        ay += tension * (meanY / degree - dy);
        az += tension * (meanZ / degree - dz);
      }
      if (weight > 0) {
        const press = pressWeight[index];
        const load = loadWeight[index];
        const share = press / (press + load);
        ax += grip * ((pressTarget[o] * share + loadTarget[o] * (1 - share)) - dx);
        ay += grip * ((pressTarget[o + 1] * share + loadTarget[o + 1] * (1 - share)) - dy);
        az += grip * ((pressTarget[o + 2] * share + loadTarget[o + 2] * (1 - share)) - dz);
      }
      let flowX = 0, flowY = 0, flowZ = 0;
      for (let p = neighbourStart[index]; p < end; p++) {
        const q = neighbour[p] * 3;
        flowX += velocity[q] - velocity[o];
        flowY += velocity[q + 1] - velocity[o + 1];
        flowZ += velocity[q + 2] - velocity[o + 2];
      }
      const viscosity = degree ? VISCOSITY / degree : 0;
      let vx = (velocity[o] + flowX * viscosity + ax * dt) * damping;
      let vy = (velocity[o + 1] + flowY * viscosity + ay * dt) * damping;
      let vz = (velocity[o + 2] + flowZ * viscosity + az * dt) * damping;
      let x = dx + vx * dt;
      let y = dy + vy * dt;
      let z = dz + vz * dt;

      // Tissue bottoms out at maxDepth. It may bulge as far as the press rim
      // needs, plus a little more where the tissue bounces.
      const along = x * nx + y * ny + z * nz;
      const outward = outwardLimit[index];
      if (along < -maxDepth || along > outward) {
        const limit = along < 0 ? -maxDepth : outward;
        const correction = limit - along;
        x += nx * correction;
        y += ny * correction;
        z += nz * correction;
        const inward = vx * nx + vy * ny + vz * nz;
        if ((along < 0 && inward < 0) || (along > 0 && inward > 0)) {
          vx -= nx * inward;
          vy -= ny * inward;
          vz -= nz * inward;
        }
      }
      const magnitudeSq = x * x + y * y + z * z;
      const speedSq = vx * vx + vy * vy + vz * vz;
      if (weight === 0 && magnitudeSq < SLEEP_DISPLACEMENT_SQ && speedSq < SLEEP_VELOCITY_SQ) {
        awake[index] = 0;
        displacement[o] = 0; displacement[o + 1] = 0; displacement[o + 2] = 0;
        velocity[o] = 0; velocity[o + 1] = 0; velocity[o + 2] = 0;
        markRetired(index);
        continue;
      }
      displacement[o] = x; displacement[o + 1] = y; displacement[o + 2] = z;
      velocity[o] = vx; velocity[o + 1] = vy; velocity[o + 2] = vz;
      awakeList[kept++] = index;
      if (magnitudeSq > WAKE_DISPLACEMENT_SQ) {
        // Let the load travel: deforming vertices hand it to their neighbours.
        for (let p = neighbourStart[index]; p < end; p++) wake(neighbour[p]);
      }
    }
    awakeCount = kept;
  }

  /** Write rest + displacement and tilt the rest normal along the local slope. */
  function writeVertex(index, deformed) {
    const slot = slots[slotIndex[index]];
    const local = index - slot.base;
    const o = index * 3;
    const w = local * 3;
    const out = slot.position.array;
    const normals = slot.normal.array;
    slotDirty[slotIndex[index]] = true;
    for (let k = 0; k < 3; k++) written[o + k] = deformed ? displacement[o + k] : 0;
    if (!deformed) {
      out[w] = rest[o]; out[w + 1] = rest[o + 1]; out[w + 2] = rest[o + 2];
      normals[w] = restNormal[o]; normals[w + 1] = restNormal[o + 1]; normals[w + 2] = restNormal[o + 2];
      return;
    }
    out[w] = rest[o] + displacement[o] + bulk[o];
    out[w + 1] = rest[o + 1] + displacement[o + 1] + bulk[o + 1];
    out[w + 2] = rest[o + 2] + displacement[o + 2] + bulk[o + 2];

    // A surface lifted by a along its normal has normal n - grad(a) to first
    // order. The gradient is fitted in the tangent plane from the neighbours.
    const nx = restNormal[o];
    const ny = restNormal[o + 1];
    const nz = restNormal[o + 2];
    const ax = Math.abs(nx) <= Math.abs(ny) && Math.abs(nx) <= Math.abs(nz) ? 1 : 0;
    const ay = ax ? 0 : Math.abs(ny) <= Math.abs(nz) ? 1 : 0;
    const az = ax || ay ? 0 : 1;
    const t1x = ny * az - nz * ay;
    const t1y = nz * ax - nx * az;
    const t1z = nx * ay - ny * ax;
    const t1Length = Math.hypot(t1x, t1y, t1z) || 1;
    const ux = t1x / t1Length;
    const uy = t1y / t1Length;
    const uz = t1z / t1Length;
    const vx = ny * uz - nz * uy;
    const vy = nz * ux - nx * uz;
    const vz = nx * uy - ny * ux;
    const here = displacement[o] * nx + displacement[o + 1] * ny + displacement[o + 2] * nz;
    let s11 = 0;
    let s12 = 0;
    let s22 = 0;
    let b1 = 0;
    let b2 = 0;
    const end = neighbourStart[index + 1];
    for (let p = neighbourStart[index]; p < end; p++) {
      const other = neighbour[p];
      const q = other * 3;
      const ex = rest[q] - rest[o];
      const ey = rest[q + 1] - rest[o + 1];
      const ez = rest[q + 2] - rest[o + 2];
      const px = ex * ux + ey * uy + ez * uz;
      const py = ex * vx + ey * vy + ez * vz;
      const difference = displacement[q] * restNormal[q] + displacement[q + 1] * restNormal[q + 1]
        + displacement[q + 2] * restNormal[q + 2] - here;
      s11 += px * px;
      s12 += px * py;
      s22 += py * py;
      b1 += px * difference;
      b2 += py * difference;
    }
    let g1 = 0;
    let g2 = 0;
    const determinant = s11 * s22 - s12 * s12;
    if (determinant > 1e-16) {
      g1 = (s22 * b1 - s12 * b2) / determinant;
      g2 = (s11 * b2 - s12 * b1) / determinant;
    }
    const slope = Math.hypot(g1, g2);
    if (slope > 2.5) {
      // Keep very steep dent walls from folding the shading normal past the rim.
      g1 *= 2.5 / slope;
      g2 *= 2.5 / slope;
    }
    let hx = nx - (g1 * ux + g2 * vx);
    let hy = ny - (g1 * uy + g2 * vy);
    let hz = nz - (g1 * uz + g2 * vz);
    const length = Math.hypot(hx, hy, hz) || 1;
    normals[w] = hx / length;
    normals[w + 1] = hy / length;
    normals[w + 2] = hz / length;
  }

  /** Let every layer write, then settle the surface they made together. */
  function flush() {
    surface.restore();
    writeLayers();
    composeVolumes();
    const dirty = slots.some(slot => slot.position.version !== slot.seen);
    if (dirty || surfaceMoved) surface.apply();
    surfaceMoved = dynamics.active || presses.length > 0 || awakeCount > 0 || volumeOn.size > 0;
    for (const slot of slots) slot.seen = slot.position.version;
  }

  function writeLayers() {
    maxDisplacement = 0;
    for (let k = 0; k < awakeCount; k++) {
      const index = awakeList[k];
      const o = index * 3;
      maxDisplacement = Math.max(maxDisplacement, Math.hypot(
        displacement[o], displacement[o + 1], displacement[o + 2]));
      const moved = Math.abs(displacement[o] - written[o]) + Math.abs(displacement[o + 1] - written[o + 1])
        + Math.abs(displacement[o + 2] - written[o + 2]);
      // A garment resting on the skin keeps vertices awake without moving them.
      if (moved > SETTLED) writeVertex(index, true);
    }
    for (const index of retired) {
      writeVertex(index, false);
      retiredMark[index] = 0;
    }
    retired.length = 0;
    zones.measure();
    // Volume swelling only changes when some dented vertex did.
    const carried = dynamics.active || presses.length > 0;
    const moving = carried || zones.changed || gravity.changed;
    // One more write after momentum or a press ends clears its offsets.
    if (moving || dynamicsShown) {
      writeDynamics();
      dynamicsShown = carried;
      zones.shown();
    }
    slots.forEach((slot, s) => {
      if (slotPositionDirty[s]) {
        slot.position.needsUpdate = true;
        slotPositionDirty[s] = false;
      }
      if (!slotDirty[s]) return;
      slot.position.needsUpdate = true;
      slot.normal.needsUpdate = true;
      slotDirty[s] = false;
    });
  }

  // Volume parts: tetrahedral layers that override the vertices they cover, each
  // switched on its own. mu is shear stiffness; depth and fade are scene units.
  const VOLUME_PARTS = {
    breast: {breasts: true, mu: 600, shell: 8, lift: 0.4, stiffVolume: 6, drag: 5, fade: 0.25},
    abdomen: {regions: ['abdomen', 'waist'], forward: 1, nu: 8, nv: 7, nw: 2, depth: 0.18, mu: 2200, drag: 7, fade: 0.12},
    bust: {regions: ['bust'], sides: true, forward: 1, nu: 4, nv: 4, nw: 2, depth: 0.25, mu: 500, drag: 5, fade: 0.18},
    buttocks: {regions: ['hips', 'back'], sides: true, forward: -1, above: 0.46, below: 0.575, nu: 5, nv: 5, nw: 2, depth: 0.2, mu: 1500, drag: 7, fade: 0.14},
    thighs: {regions: ['thigh'], sides: true, sleeve: true, nu: 10, nv: 6, nw: 1, depth: 0.11, mu: 4500, drag: 8, fade: 0.25},
    calves: {regions: ['calf'], sides: true, sleeve: true, nu: 8, nv: 5, nw: 1, depth: 0.08, mu: 2500, drag: 9, fade: 0.15},
    arms: {regions: ['upperArm'], sides: true, sleeve: true, upperArm: true, nu: 8, nv: 5, nw: 1, depth: 0.07, mu: 1500, drag: 8, fade: 0.15}
  };
  const volumeBuilt = new Map(), volumeOn = new Set();
  // High detail: half as many cells again each way, one more depth layer and
  // three times the substeps. Slower, and closer to a continuous solid.
  let detailed = false;
  const refined = spec => ({...spec, nu: Math.round(spec.nu * 1.5), nv: Math.round(spec.nv * 1.5),
    nw: spec.nw + 1, substeps: 12});
  const bodyInfoOf = () => slots.map(slot => slot.geometry.userData?.bodySurface).find(info => info?.stature);
  const offsetOut = [0, 0, 0];

  /** 0 at the edge of the set, 1 at the fade distance or further in, measured over the skin. */
  function fadeFromEdge(indices, fade) {
    const distance = new Map(indices.map(i => [i, Infinity])), queue = [];
    const gap = (i, j) => Math.hypot(rest[i * 3] - rest[j * 3], rest[i * 3 + 1] - rest[j * 3 + 1], rest[i * 3 + 2] - rest[j * 3 + 2]);
    for (const i of indices) {
      for (let p = neighbourStart[i]; p < neighbourStart[i + 1]; p++) {
        const j = neighbour[p];
        // The hidden waist cap is stitched across the seam; it is not an edge of the skin.
        if (!distance.has(j) && !slots[slotIndex[j]].mesh.name.includes('cap')) { distance.set(i, 0); queue.push(i); break; }
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], d = distance.get(i);
      for (let p = neighbourStart[i]; p < neighbourStart[i + 1]; p++) {
        const j = neighbour[p], next = d + gap(i, j);
        if (next < fade && next < distance.get(j)) { distance.set(j, next); queue.push(j); }
      }
    }
    return Float32Array.from(indices, i => {
      const t = Math.min(1, distance.get(i) / fade);
      return t * t * (3 - 2 * t);
    });
  }

  /** The ends of a limb patch: centres of its lowest and highest tenth. */
  function limbAxis(indices) {
    const sorted = [...indices].sort((a, b) => rest[a * 3 + 2] - rest[b * 3 + 2]);
    const tenth = Math.max(1, sorted.length / 10 | 0);
    return [sorted.slice(0, tenth), sorted.slice(-tenth)].map(end =>
      [0, 1, 2].map(k => end.reduce((sum, i) => sum + rest[i * 3 + k], 0) / end.length));
  }

  /** Vertices of each patch of one part: one, or right and left. */
  function volumePatches(spec) {
    const info = bodyInfoOf();
    const lists = spec.sides ? [[], []] : [[]];
    const axes = [];
    if (spec.upperArm) {
      const marks = info?.landmarks;
      if (!marks?.shoulderOrigin || !marks?.elbow) return [];
      const xyz = v => Array.isArray(v) ? v : [v.x, v.y, v.z];
      for (const side of [1, -1]) axes.push([xyz(marks.shoulderOrigin), xyz(marks.elbow)].map(p => [side * Math.abs(p[0]), p[1], p[2]]));
    }
    for (let i = 0; i < vertexCount; i++) {
      if (!spec.regions.includes(TISSUE_NAMES[regionOfVertex[i]])) continue;
      const x = rest[i * 3], side = !spec.sides || x >= 0 ? 0 : 1;
      if (spec.forward && restNormal[i * 3 + 1] * spec.forward < 0.2) continue;
      if (spec.below && info && rest[i * 3 + 2] > info.floorZ + spec.below * info.stature) continue;
      if (spec.above && info && rest[i * 3 + 2] < info.floorZ + spec.above * info.stature) continue;
      // The inner-thigh bridge is tied to the legs and follows them.
      if (slots[slotIndex[i]].mesh.name.includes('inner-thigh')) continue;
      if (spec.upperArm) {
        const [from, to] = axes[side], along = to.map((v, k) => v - from[k]);
        const t = along.reduce((sum, v, k) => sum + v * (rest[i * 3 + k] - from[k]), 0) / along.reduce((sum, v) => sum + v * v, 0);
        if (t < 0.12 || t > 1) continue;
      }
      lists[side].push(i);
    }
    return lists.flatMap((indices, side) => {
      if (indices.length < 40) return [];
      let options = spec;
      if (spec.sleeve) {
        const [from, to] = spec.upperArm ? axes[side] : limbAxis(indices);
        options = {...spec, from, to};
      } else {
        const facing = indices.reduce((sum, i) => sum + restNormal[i * 3 + 1], 0);
        options = {...spec, front: spec.forward ?? (facing < 0 ? -1 : 1)};
      }
      return [{
        tet: createTetTissue(rest, indices, options), indices, blend: fadeFromEdge(indices, spec.fade), owns: Boolean(spec.owns)
      }];
    });
  }

  // The breast-shaped volume takes the place of the flat bust slab.
  const activePatches = () => [...volumeOn]
    .filter(name => name !== 'bust' || !volumeOn.has('breast'))
    .flatMap(name => volumeBuilt.get(name));

  function breastPatches(spec) {
    return gravity.breasts.map(breast => {
      const {indices} = breast;
      const options = {...spec, shape: breastVolume(rest, breast)};
      return {
        tet: createTetTissue(rest, indices, options), indices,
        blend: fadeFromEdge(indices, spec.fade), owns: true, lift: spec.lift
      };
    });
  }

  /** Switch one volume part; returns whether it is on. */
  function setVolumetric(on, part = 'abdomen') {
    const spec = VOLUME_PARTS[part];
    if (!spec) return false;
    if (on && !volumeBuilt.has(part)) {
      // The breast shape brings its own grid, so high detail adds substeps only.
      volumeBuilt.set(part, spec.breasts ? breastPatches(detailed ? {...spec, substeps: 12} : spec)
        : volumePatches(detailed ? refined(spec) : spec));
    }
    const patches = volumeBuilt.get(part) ?? [];
    if (on && patches.length) volumeOn.add(part);
    else volumeOn.delete(part);
    for (const patch of patches) {
      patch.tet.reset();
      for (const index of patch.indices) wake(index);
    }
    return volumeOn.has(part);
  }

  /** Rebuild the volume parts that are on at high or ordinary detail. */
  function setDetail(on) {
    if (Boolean(on) === detailed) return detailed;
    const parts = [...volumeOn];
    for (const part of parts) setVolumetric(false, part);
    detailed = Boolean(on);
    volumeBuilt.clear();
    for (const part of parts) setVolumetric(true, part);
    return detailed;
  }

  // Surface height along the rest normal, for lighting the volume's shape.
  const relief = new Float32Array(vertexCount);

  /** Tilt the normals of the patch vertices to match the composed surface. */
  function shadeVolumes(patches) {
    for (let i = 0; i < vertexCount; i++) {
      relief[i] = 0;
      for (let k = i * 3; k < i * 3 + 3; k++) relief[i] += (displacement[k] + bulk[k]) * restNormal[k];
    }
    for (const {indices} of patches) {
      for (const index of indices) {
        const slot = slots[slotIndex[index]], w = (index - slot.base) * 3, out = slot.position.array, o = index * 3;
        relief[index] = 0;
        for (let k = 0; k < 3; k++) relief[index] += (out[w + k] - rest[o + k]) * restNormal[o + k];
      }
    }
    for (const {indices} of patches) {
      for (const index of indices) {
        const o = index * 3, nx = restNormal[o], ny = restNormal[o + 1], nz = restNormal[o + 2];
        // Least-squares gradient of the height over the neighbours' tangent offsets.
        let ux = 0, uy = 0, uz = 0, vx, vy, vz;
        if (Math.abs(nz) < 0.9) { const s = 1 / Math.hypot(nx, ny); ux = -ny * s; uy = nx * s; }
        else { const s = 1 / Math.hypot(ny, nz); uy = -nz * s; uz = ny * s; }
        vx = ny * uz - nz * uy; vy = nz * ux - nx * uz; vz = nx * uy - ny * ux;
        let s11 = 0, s12 = 0, s22 = 0, b1 = 0, b2 = 0;
        for (let p = neighbourStart[index]; p < neighbourStart[index + 1]; p++) {
          const j = neighbour[p], q = j * 3;
          const dx = rest[q] - rest[o], dy = rest[q + 1] - rest[o + 1], dz = rest[q + 2] - rest[o + 2];
          const a = dx * ux + dy * uy + dz * uz, b = dx * vx + dy * vy + dz * vz, h = relief[j] - relief[index];
          s11 += a * a; s12 += a * b; s22 += b * b; b1 += a * h; b2 += b * h;
        }
        const det = s11 * s22 - s12 * s12;
        const g1 = det > 1e-14 ? (b1 * s22 - b2 * s12) / det : 0;
        const g2 = det > 1e-14 ? (b2 * s11 - b1 * s12) / det : 0;
        const x = nx - g1 * ux - g2 * vx, y = ny - g1 * uy - g2 * vy, z = nz - g1 * uz - g2 * vz;
        const length = Math.hypot(x, y, z) || 1;
        const slot = slots[slotIndex[index]], w = (index - slot.base) * 3, normals = slot.normal.array;
        normals[w] = x / length; normals[w + 1] = y / length; normals[w + 2] = z / length;
        slot.normal.needsUpdate = true;
      }
    }
  }

  function stepVolumetric(dt) {
    const pressing = presses.map(p =>
      ({center: p.center, direction: p.direction, radius: p.radius, depth: maxDepth * p.strength * 0.6}));
    // The breast volume carries its own weight and momentum. For the other parts
    // those belong to the momentum layer, and the volume only answers contact.
    for (const {tet, indices, owns, lift} of activePatches()) {
      if (!owns) {
        if (pressing.length || !tet.quiet) tet.step(dt, [0, 0, 0], pressing);
        continue;
      }
      // motionAt adds into the kick, already with the sign the tissue feels.
      volumeKick.fill(0);
      dynamics.motionAt(indices, volumeKick, volumePull);
      // A change of the skeleton's velocity arrives once per drive().
      if (kickPending) tet.kick(volumeKick);
      // The fitted shape already stands under gravity, so only the change pulls.
      // Lying down, the full loss of downward weight carries the breast too far
      // toward the head to look right, so only part of it is applied.
      if (volumePull[2] > 0) volumePull[2] *= lift;
      const loaded = Math.hypot(...volumePull) > 0.05;
      if (loaded || kickPending || pressing.length || !tet.quiet) tet.step(dt, volumePull, pressing);
    }
    kickPending = false;
  }
  const volumeKick = [0, 0, 0], volumePull = [0, 0, 0], carriedOut = [0, 0, 0];
  let kickPending = false;

  // What the connective tissue sees: the per-vertex layer, replaced inside a
  // volume patch by the volume's own.
  const linkedDisplacement = new Float32Array(vertexCount * 3);
  const linkedVelocity = new Float32Array(vertexCount * 3);
  const sentVelocity = new Float32Array(vertexCount * 3);
  const patchShare = new Float32Array(vertexCount);
  const motionOut = [0, 0, 0], speedOut = [0, 0, 0];

  /**
   * Fascia and internal tissue act on the motion that is drawn, and their
   * impulses go back to whichever layer drew it, in the same proportion.
   */
  function stepStructures(dt) {
    if (!volumeOn.size) {
      structures.step(dt, displacement, velocity, awake, wake);
      return;
    }
    const patches = activePatches();
    linkedDisplacement.set(displacement);
    linkedVelocity.set(velocity);
    for (const {tet, indices, blend} of patches) {
      for (let s = 0; s < indices.length; s++) {
        const index = indices[s], o = index * 3, share = blend[s];
        tet.offset(s, motionOut);
        tet.velocityAt(s, speedOut);
        for (let k = 0; k < 3; k++) {
          linkedDisplacement[o + k] += (motionOut[k] - displacement[o + k]) * share;
          linkedVelocity[o + k] += (speedOut[k] - velocity[o + k]) * share;
        }
        const x = linkedDisplacement[o], y = linkedDisplacement[o + 1], z = linkedDisplacement[o + 2];
        if (x * x + y * y + z * z > WAKE_DISPLACEMENT_SQ) wake(index);
      }
    }
    sentVelocity.set(linkedVelocity);
    structures.step(dt, linkedDisplacement, linkedVelocity, awake, wake);
    // Outside the patches the whole impulse belongs to the per-vertex layer.
    patchShare.fill(0);
    for (const patch of patches) {
      const {tet, indices, blend} = patch;
      for (let s = 0; s < indices.length; s++) {
        const o = indices[s] * 3, share = blend[s];
        const x = linkedVelocity[o] - sentVelocity[o], y = linkedVelocity[o + 1] - sentVelocity[o + 1];
        const z = linkedVelocity[o + 2] - sentVelocity[o + 2];
        patchShare[indices[s]] = share;
        if (share > 0 && (x || y || z)) tet.push(s, x * share, y * share, z * share);
      }
      tet.commit();
    }
    for (let k = 0; k < awakeCount; k++) {
      const index = awakeList[k], o = index * 3, keep = 1 - patchShare[index];
      for (let c = 0; c < 3; c++) velocity[o + c] += (linkedVelocity[o + c] - sentVelocity[o + c]) * keep;
    }
  }

  /** The one place where a volume patch and the other layers become a surface. */
  function composeVolumes() {
    for (const {tet, indices, blend, owns} of activePatches()) {
      for (let s = 0; s < indices.length; s++) {
        const index = indices[s], o = index * 3, slot = slots[slotIndex[index]];
        const w = (index - slot.base) * 3, out = slot.position.array, share = blend[s];
        tet.offset(s, offsetOut);
        // A dent is never shallower than without the volume layer, which is
        // too coarse to take the shape of a fingertip.
        let dent = 0, volume = 0;
        for (let k = 0; k < 3; k++) {
          dent += displacement[o + k] * restNormal[o + k];
          volume += offsetOut[k] * restNormal[o + k];
        }
        const extra = dent < 0 ? Math.min(0, dent - volume) : 0;
        // The volume replaces the per-vertex layer. Zone swelling carries on
        // across the patch edge, and so do momentum and pose sag
        // unless this volume does that work itself.
        if (owns) {
          dynamics.offset(index, carriedOut);
        } else carriedOut.fill(0);
        for (let k = 0; k < 3; k++) {
          const local = displacement[o + k];
          const volumed = offsetOut[k] + extra * restNormal[o + k];
          out[w + k] = rest[o + k] + bulk[o + k] + local + (volumed - local - carriedOut[k]) * share;
        }
        slot.position.needsUpdate = true;
        slotPositionDirty[slotIndex[index]] = true;
      }
    }
    shadeVolumes(activePatches());
  }

  function step(deltaSeconds) {
    if (disposed) return;
    accumulator += Math.min(Math.max(deltaSeconds, 0), 0.055);
    let iterations = 0;
    while (accumulator >= FIXED_STEP && iterations < MAX_SUBSTEPS) {
      applyPresses(FIXED_STEP);
      stepStructures(FIXED_STEP);
      integrate(FIXED_STEP);
      dynamics.step(FIXED_STEP);
      stepGravity(FIXED_STEP);
      if (volumeOn.size) stepVolumetric(FIXED_STEP);
      accumulator -= FIXED_STEP;
      iterations++;
    }
    if (iterations) flush();
  }

  /** Start a fingertip-sized load. Returns a press id, or -1 when ignored. */
  function beginPress(localPoint, localNormal, {strength = 1, radiusScale = 1, hand = false} = {}) {
    if (disposed || !localPoint || !localNormal) return -1;
    const press = {
      id: ++pressSerial,
      hand,
      center: localPoint.clone(),
      direction: localNormal.clone().multiplyScalar(-1).normalize(),
      strength: clamp(Number(strength) || 1, 0.05, 1),
      radiusScale: clamp(Number(radiusScale) || 1, 0.25, 3),
      radius: 0,
      age: 0,
      shear: new Three.Vector3(),
      tissueIndex: -1,
      vertices: new Int32Array(0),
      dent: new Float32Array(0),
      rim: new Float32Array(0),
      weight: new Float32Array(0),
      builtCenter: new Three.Vector3(1e9, 1e9, 1e9),
      builtRadius: 0
    };
    press.tissueIndex = snapToRest(press.center, press.direction);
    press.radius = baseRadius * radiusScaleAt(press.tissueIndex) * press.radiusScale;
    buildRegion(press);
    presses.push(press);
    dynamics.impulse(press.center, press.direction, 0.5 * press.strength);
    return press.id;
  }

  function movePress(id, localPoint, localNormal = null, strength) {
    const press = presses.find(item => item.id === id);
    if (!press || !localPoint) return false;
    if (Number.isFinite(strength)) press.strength = clamp(strength, 0.05, 1);
    if (localNormal) {
      press.direction.copy(localNormal).multiplyScalar(-1).normalize();
      press.builtCenter.set(1e9, 1e9, 1e9);
    }
    const next = point.copy(localPoint);
    // Crossing between body parts resizes the press with the new tissue.
    const tissueIndex = snapToRest(next, press.direction);
    if (tissueIndex >= 0) press.tissueIndex = tissueIndex;
    // Flesh dragged by a moving fingertip shears with its recent travel.
    press.shear.addScaledVector(next.sub(press.center), SHEAR_GAIN);
    if (press.shear.lengthSq() > MAX_SHEAR * MAX_SHEAR) press.shear.setLength(MAX_SHEAR);
    press.center.copy(next);
    return true;
  }

  function endPress(id) {
    const at = presses.findIndex(item => item.id === id);
    if (at < 0) return false;
    presses.splice(at, 1);
    return true;
  }

  /** Drop the garment loads of the previous frame before adding new ones. */
  function clearLoads() {
    for (const index of loadTouched) {
      const o = index * 3;
      loadWeight[index] = 0;
      loadDepth[index] = 0;
      loadTarget[o] = 0;
      loadTarget[o + 1] = 0;
      loadTarget[o + 2] = 0;
      loadMark[index] = 0;
    }
    loadTouched.length = 0;
  }

  /** Record the deeper of the current and a new garment push on one vertex. */
  function setLoadDepth(index, depth, weight) {
    const o = index * 3;
    if (depth > loadDepth[index]) {
      loadDepth[index] = depth;
      loadTarget[o] = -restNormal[o] * depth;
      loadTarget[o + 1] = -restNormal[o + 1] * depth;
      loadTarget[o + 2] = -restNormal[o + 2] * depth;
    }
    loadWeight[index] = Math.max(loadWeight[index], weight);
    if (!loadMark[index]) {
      loadMark[index] = 1;
      loadTouched.push(index);
    }
    wake(index);
  }

  /** One-shot region load: something pushes `depth` into the skin around a point. */
  function addLoad(localPoint, depth, radius = baseRadius * 0.6, localNormal = null) {
    if (disposed || !localPoint || !(depth > 0) || !(radius > 0)) return 0;
    let touched = 0;
    const inward = localNormal
      ? point.copy(localNormal).multiplyScalar(-1).normalize()
      : point.set(0, 0, 0);
    collectRegion(grid, rest, localPoint, radius, (index, distance) => {
      const x = distance / radius;
      if (x >= 1) return;
      const o = index * 3;
      const facing = localNormal
        ? clamp(-(restNormal[o] * inward.x + restNormal[o + 1] * inward.y + restNormal[o + 2] * inward.z), 0, 1)
        : 1;
      if (facing <= 0) return;
      const falloff = dentProfile(x) * facing;
      setLoadDepth(index, depth * falloff, falloff);
      touched++;
    });
    return touched;
  }

  /**
   * Per-vertex load for a garment that shares the vertex order of one skin
   * mesh. `inward` holds how far each garment vertex is pushed along the rest
   * normal; the garment's resting gap is subtracted before it counts.
   */
  function addVertexLoad(mesh, inward, {gap = 0} = {}) {
    const slot = slotOf.get(mesh);
    if (!slot) throw new RangeError('Vertex loads need one of the registered skin meshes.');
    let touched = 0;
    for (let local = 0; local < slot.count; local++) {
      const penetration = inward[local] - gap;
      if (!(penetration > 0)) continue;
      // The skin stays just inside the garment so the two surfaces never coincide.
      setLoadDepth(slot.base + local, Math.min(penetration + LOAD_MARGIN, maxDepth), 1);
      touched++;
    }
    return touched;
  }

  function reset() {
    dynamics.reset();
    structures.reset();
    zones.reset();
    gravity.reset();
    surface.reset();
    surfaceMoved = false;
    dynamicsShown = false;
    bulk.fill(0);
    written.fill(0);
    for (const patch of activePatches()) { patch.tet.reset(); }
    displacement.fill(0);
    velocity.fill(0);
    pressWeight.fill(0);
    pressTarget.fill(0);
    pressDepth.fill(0);
    pressRim.fill(0);
    pressDrag.fill(0);
    pressShear.fill(0);
    loadWeight.fill(0);
    loadDepth.fill(0);
    loadTarget.fill(0);
    awake.fill(0);
    pressMark.fill(0);
    loadMark.fill(0);
    retiredMark.fill(0);
    awakeCount = 0;
    pressTouched.length = 0;
    loadTouched.length = 0;
    retired.length = 0;
    presses.length = 0;
    accumulator = 0;
    maxDisplacement = 0;
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s];
      slot.position.array.set(rest.subarray(slot.base * 3, (slot.base + slot.count) * 3));
      slot.normal.array.set(restNormal.subarray(slot.base * 3, (slot.base + slot.count) * 3));
      slot.position.needsUpdate = true;
      slot.normal.needsUpdate = true;
      slotPositionDirty[s] = false;
      slotDirty[s] = false;
    }
  }

  /**
   * Feed this frame's skeleton motion (createJoints().motion, or null in the
   * fitting pose) into the momentum layer.
   */
  function drive(motion, dt) {
    kickPending = true;
    if (disposed) return;
    if (!motion) {
      dynamics.drive(null, dt);
      return;
    }
    const welds = new Map(motion.parts.map(part => [part.source, part.weld]));
    dynamics.drive(i => {
      const slot = slots[slotIndex[i]], weld = welds.get(slot.mesh);
      return weld ? {points: motion.points, rotation: motion.rotation, index: weld[i - slot.base]} : null;
    }, dt);
  }

  function setFirmness(value) {
    tissue = softSkinTissue(value);
    rebuildTissue();
    dynamics.tune(tissue.stiffnessScale, elasticityMultiplier);
    tuneStructures();
    return tissue.firmness;
  }

  /** Scale the yield/compliance of every region without flattening their relative values. */
  function setElasticityMultiplier(value) {
    const next = Number.isFinite(Number(value)) ? clamp(Number(value), 0.25, 2) : 1;
    if (Math.abs(next - elasticityMultiplier) < 1e-6) return elasticityMultiplier;
    elasticityMultiplier = next;
    rebuildTissue();
    dynamics.tune(tissue.stiffnessScale, elasticityMultiplier);
    tuneStructures();
    return elasticityMultiplier;
  }

  /** Change the tissue of one body part; see SKIN_TISSUE for the scales. */
  function setTissue(region, patch = {}) {
    const entry = tissueTable[region];
    if (!entry) throw new RangeError('Unknown skin tissue region: ' + region);
    for (const key of TISSUE_KEYS) {
      const value = patch[key];
      if (value === undefined) continue;
      if (!(value >= 0 && value <= 1)) throw new RangeError('Skin tissue ' + key + ' must lie within 0..1.');
      entry[key] = value;
    }
    assignTissue();
    dynamics.tune(tissue.stiffnessScale, elasticityMultiplier);
    tuneStructures();
  }

  /** Name of the body part one vertex belongs to; see SKIN_TISSUE. */
  function regionAt(mesh, localIndex) {
    const slot = slotOf.get(mesh);
    if (!slot) throw new RangeError('regionAt needs one of the registered skin meshes.');
    return TISSUE_NAMES[regionOfVertex[slot.base + localIndex]];
  }

  /** Effective tissue values after anatomical assignment and boundary blending. */
  function tissueAt(mesh, localIndex) {
    const slot = slotOf.get(mesh);
    if (!slot) throw new RangeError('tissueAt needs one of the registered skin meshes.');
    if (!Number.isInteger(localIndex) || localIndex < 0 || localIndex >= slot.count) {
      throw new RangeError('tissueAt vertex index is outside the registered mesh.');
    }
    const index = slot.base + localIndex;
    return {
      elasticity: clamp(scales[0][index] * elasticityMultiplier, 0, 1),
      stiffness: scales[1][index],
      bounce: scales[2][index]
    };
  }

  /** Inward displacement along the rest normal of one vertex; positive is a dent. */
  function depthAt(mesh, localIndex) {
    const slot = slotOf.get(mesh);
    if (!slot) throw new RangeError('depthAt needs one of the registered skin meshes.');
    const o = (slot.base + localIndex) * 3;
    return -(displacement[o] * restNormal[o] + displacement[o + 1] * restNormal[o + 1]
      + displacement[o + 2] * restNormal[o + 2]);
  }

  function displacementAt(mesh, localIndex, target = new Three.Vector3()) {
    const slot = slotOf.get(mesh);
    if (!slot) throw new RangeError('displacementAt needs one of the registered skin meshes.');
    const o = (slot.base + localIndex) * 3;
    return target.set(displacement[o], displacement[o + 1], displacement[o + 2]);
  }

  return {
    setVolumetric,
    setDetail,
    meshes: slots.map(slot => slot.mesh),
    beginPress,
    movePress,
    endPress,
    clearLoads,
    addLoad,
    addVertexLoad,
    step,
    flush,
    reset,
    setFirmness,
    setElasticityMultiplier,
    setTissue,
    bounce: () => dynamics.bounce(),
    drive,
    /** Vertices whose skeleton motion the momentum layer reads. */
    get anchors() {
      return Array.from(dynamics.anchors, i => ({mesh: slots[slotIndex[i]].mesh, index: i - slots[slotIndex[i]].base}));
    },
    zoneAt: (mesh, local) => zones.at(slotOf.get(mesh).base + local),
    get zones() { return zones.sizes; },
    regionAt,
    tissueAt,
    depthAt,
    displacementAt,
    dispose() {
      if (disposed) return;
      disposed = true;
      reset();
      presses.length = 0;
    },
    get tissue() { return tissue; },
    get regions() { return {...regionCounts}; },
    get maxDepth() { return maxDepth; },
    get structures() { return structures.metrics; },
    get metrics() {
      return {
        vertexCount,
        linkCount,
        stitchCount: linkCount - edgeCount,
        awakeVertexCount: awakeCount,
        pressCount: presses.length,
        loadedVertexCount: loadTouched.length,
        maxDisplacement,
        firmness: tissue.firmness,
        elasticityMultiplier
      };
    }
  };
}
