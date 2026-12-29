/**
 * Sparse connective and deep-tissue mechanics for the soft skin.
 *
 * Fascia is represented by a capped set of axial springs selected from existing
 * mesh edges. Internal tissue is a low-resolution set of mass points, each
 * attached to one skin sample and linked to nearby samples in the same region.
 * Ligaments are a separate, stiffer set of links across anatomical region
 * boundaries. All topology is built once; step() reuses typed arrays and never
 * searches the mesh or allocates temporary collections.
 */

const CELL = 0.18;
const MAX_FASCIA_LINKS = 12000;
const MAX_INTERNAL_NODES = 512;
const MAX_INTERNAL_LINKS = 1600;
const MAX_LIGAMENT_LINKS = 256;
const MAX_LINK_DEGREE = 4;
const ACTIVE_DISPLACEMENT_SQ = 1e-10;
const ACTIVE_VELOCITY_SQ = 1e-7;
const SLEEP_DISPLACEMENT_SQ = 1e-9;
const SLEEP_VELOCITY_SQ = 1e-7;
const SKIN_REACTION = 0.35;
const MAX_FORCE = 18;
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

const INTERNAL_PROFILE = {
  abdomen: {mass: 1.8, restore: 250, damping: 14, attach: 190, attachDamping: 8},
  bust: {mass: 2.1, restore: 330, damping: 18, attach: 250, attachDamping: 10},
  hips: {mass: 2.0, restore: 360, damping: 16, attach: 230, attachDamping: 9},
  thigh: {mass: 2.2, restore: 460, damping: 18, attach: 260, attachDamping: 10},
  calf: {mass: 1.8, restore: 560, damping: 21, attach: 280, attachDamping: 11},
  waist: {mass: 1.6, restore: 390, damping: 17, attach: 220, attachDamping: 9},
  back: {mass: 2.2, restore: 650, damping: 23, attach: 290, attachDamping: 12},
  chest: {mass: 2.0, restore: 620, damping: 22, attach: 280, attachDamping: 11},
  arm: {mass: 1.1, restore: 390, damping: 16, attach: 190, attachDamping: 8},
  shoulder: {mass: 1.4, restore: 530, damping: 21, attach: 240, attachDamping: 10},
  upperArm: {mass: 1.2, restore: 440, damping: 18, attach: 210, attachDamping: 9},
  elbow: {mass: 0.9, restore: 690, damping: 25, attach: 250, attachDamping: 12},
  forearm: {mass: 1.0, restore: 570, damping: 22, attach: 230, attachDamping: 11},
  wrist: {mass: 0.7, restore: 760, damping: 28, attach: 250, attachDamping: 13},
  neck: {mass: 0.9, restore: 620, damping: 23, attach: 230, attachDamping: 11},
  knee: {mass: 0.9, restore: 780, damping: 28, attach: 260, attachDamping: 13},
  ankle: {mass: 0.7, restore: 800, damping: 29, attach: 250, attachDamping: 13},
  foot: {mass: 0.8, restore: 850, damping: 30, attach: 240, attachDamping: 13}
};

const LIGAMENT_REGION_PAIRS = [
  ['shoulder', 'upperArm'], ['upperArm', 'elbow'], ['elbow', 'forearm'],
  ['thigh', 'knee'], ['knee', 'calf'], ['calf', 'ankle'], ['ankle', 'foot']
];

function vectorLength(x, y, z) {
  return Math.hypot(x, y, z);
}

function makePackedLinks(source, count) {
  const a = new Int32Array(count);
  const b = new Int32Array(count);
  const axis = new Float32Array(count * 3);
  const stiffness = new Float32Array(count);
  const nonlinear = new Float32Array(count);
  const damping = new Float32Array(count);
  const slack = new Float32Array(count);
  const limit = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const link = source[i];
    a[i] = link.a;
    b[i] = link.b;
    axis[i * 3] = link.x;
    axis[i * 3 + 1] = link.y;
    axis[i * 3 + 2] = link.z;
    stiffness[i] = link.stiffness;
    nonlinear[i] = link.nonlinear;
    damping[i] = link.damping;
    slack[i] = link.slack;
    limit[i] = link.limit;
  }
  return {a, b, axis, stiffness, nonlinear, damping, slack, limit, count};
}

function cellKey(region, x, y, z) {
  return region + ':' + x + ',' + y + ',' + z;
}

export function createBodyStructures({
  rest,
  count,
  regionOfVertex,
  regionNames,
  edgePairs,
  edgeCount,
  fiberAxes
} = {}) {
  if (!(rest instanceof Float32Array) || rest.length !== count * 3
      || !(regionOfVertex instanceof Uint8Array) || regionOfVertex.length !== count
      || !(fiberAxes instanceof Float32Array) || fiberAxes.length !== count * 3
      || !Array.isArray(regionNames) || !Array.isArray(edgePairs)) {
    throw new TypeError('Body structures require packed rest positions, region ids, fiber axes and mesh edges.');
  }

  const regionId = new Map(regionNames.map((name, index) => [name, index]));
  const fasciaCandidates = [];
  const edgeTotal = Math.min(Math.max(0, edgeCount | 0), Math.floor(edgePairs.length / 2));
  const edgeStride = Math.max(1, Math.ceil(edgeTotal / MAX_FASCIA_LINKS));
  for (let edge = 0; edge < edgeTotal; edge++) {
    const a = edgePairs[edge * 2], b = edgePairs[edge * 2 + 1];
    if (a < 0 || b < 0 || a >= count || b >= count) continue;
    const region = regionOfVertex[a];
    if (region !== regionOfVertex[b]) continue;
    const ao = a * 3, bo = b * 3;
    const dx = rest[bo] - rest[ao], dy = rest[bo + 1] - rest[ao + 1], dz = rest[bo + 2] - rest[ao + 2];
    const length = vectorLength(dx, dy, dz);
    if (!(length > 1e-5 && length < 0.12)) continue;
    const fx = fiberAxes[ao] + fiberAxes[bo];
    const fy = fiberAxes[ao + 1] + fiberAxes[bo + 1];
    const fz = fiberAxes[ao + 2] + fiberAxes[bo + 2];
    const fiberLength = vectorLength(fx, fy, fz);
    if (!(fiberLength > 1e-6)) continue;
    const alignment = Math.abs((dx * fx + dy * fy + dz * fz) / (length * fiberLength));
    if (alignment < 0.48) continue;
    // Deterministic thinning keeps the spring count bounded on dense meshes.
    const hash = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0;
    if (hash % edgeStride !== 0) continue;
    fasciaCandidates.push({
      a, b, x: dx / length, y: dy / length, z: dz / length, region,
      stiffness: 72, nonlinear: 950, damping: 4, slack: 0.00008, limit: 12
    });
    if (fasciaCandidates.length >= MAX_FASCIA_LINKS) break;
  }
  const fascia = makePackedLinks(fasciaCandidates, fasciaCandidates.length);

  // Coarse internal masses are grouped by both location and tissue type, so
  // touching regions never collapse into one homogeneous particle.
  const groups = new Map();
  for (let i = 0; i < count; i++) {
    const region = regionOfVertex[i];
    const name = regionNames[region];
    if (!INTERNAL_PROFILE[name]) continue;
    const o = i * 3;
    const cx = Math.floor(rest[o] / CELL);
    const cy = Math.floor(rest[o + 1] / CELL);
    const cz = Math.floor(rest[o + 2] / CELL);
    const key = cellKey(region, cx, cy, cz);
    let group = groups.get(key);
    if (!group) {
      group = {region, cx, cy, cz, vertices: [], x: 0, y: 0, z: 0, ax: 0, ay: 0, az: 0};
      groups.set(key, group);
    }
    group.vertices.push(i);
    group.x += rest[o];
    group.y += rest[o + 1];
    group.z += rest[o + 2];
    group.ax += fiberAxes[o];
    group.ay += fiberAxes[o + 1];
    group.az += fiberAxes[o + 2];
  }

  const nodes = [];
  const nodeAtCell = new Map();
  for (const [key, group] of groups) {
    if (group.vertices.length < 3 || nodes.length >= MAX_INTERNAL_NODES) continue;
    const n = group.vertices.length;
    const x = group.x / n, y = group.y / n, z = group.z / n;
    const axisLength = vectorLength(group.ax, group.ay, group.az);
    const ax = axisLength > 1e-6 ? group.ax / axisLength : 0;
    const ay = axisLength > 1e-6 ? group.ay / axisLength : 0;
    const az = axisLength > 1e-6 ? group.az / axisLength : 1;
    let anchor = group.vertices[0], nearest = Infinity;
    for (const vertex of group.vertices) {
      const o = vertex * 3;
      const dx = rest[o] - x, dy = rest[o + 1] - y, dz = rest[o + 2] - z;
      const distance = dx * dx + dy * dy + dz * dz;
      if (distance < nearest) { nearest = distance; anchor = vertex; }
    }
    const id = nodes.length;
    nodes.push({region: group.region, cx: group.cx, cy: group.cy, cz: group.cz,
      x, y, z, ax, ay, az, anchor});
    nodeAtCell.set(key, id);
  }

  const internalCandidates = [];
  const internalDegree = new Uint8Array(nodes.length);
  const ligamentCandidates = [];
  const ligamentDegree = new Uint8Array(nodes.length);
  const neighbourOffsets = [];
  for (let z = -1; z <= 1; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
    if (x || y || z) neighbourOffsets.push([x, y, z]);
  }

  // Same-region axial links form the reduced internal/fascial network.
  for (let i = 0; i < nodes.length && internalCandidates.length < MAX_INTERNAL_LINKS; i++) {
    const a = nodes[i];
    for (const [ox, oy, oz] of neighbourOffsets) {
      if (internalDegree[i] >= MAX_LINK_DEGREE || internalCandidates.length >= MAX_INTERNAL_LINKS) break;
      const j = nodeAtCell.get(cellKey(a.region, a.cx + ox, a.cy + oy, a.cz + oz));
      if (j === undefined || j <= i || internalDegree[j] >= MAX_LINK_DEGREE) continue;
      const b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const length = vectorLength(dx, dy, dz);
      if (!(length > 0.025 && length <= CELL * 1.9)) continue;
      const alignment = Math.abs((dx * (a.ax + b.ax) + dy * (a.ay + b.ay) + dz * (a.az + b.az))
        / (length * (vectorLength(a.ax + b.ax, a.ay + b.ay, a.az + b.az) || 1)));
      if (alignment < 0.42) continue;
      internalCandidates.push({a: i, b: j, x: dx / length, y: dy / length, z: dz / length,
        region: a.region, stiffness: 105, nonlinear: 1150, damping: 5, slack: 0.0001, limit: 10});
      internalDegree[i]++;
      internalDegree[j]++;
    }
  }

  // Ligaments are distinct cross-region tensile links, limited to a small
  // number per coarse mass so they do not turn the mesh into a dense solver.
  const pairLookup = new Map();
  for (const [left, right] of LIGAMENT_REGION_PAIRS) {
    const a = regionId.get(left), b = regionId.get(right);
    if (a === undefined || b === undefined) continue;
    pairLookup.set(a + ':' + b, true);
    pairLookup.set(b + ':' + a, true);
  }
  for (let i = 0; i < nodes.length && ligamentCandidates.length < MAX_LIGAMENT_LINKS; i++) {
    const a = nodes[i];
    for (const [ox, oy, oz] of neighbourOffsets) {
      if (ligamentDegree[i] >= 2 || ligamentCandidates.length >= MAX_LIGAMENT_LINKS) break;
      for (let target = 0; target < regionNames.length; target++) {
        if (!pairLookup.has(a.region + ':' + target)) continue;
        const j = nodeAtCell.get(cellKey(target, a.cx + ox, a.cy + oy, a.cz + oz));
        if (j === undefined || j <= i || ligamentDegree[j] >= 2) continue;
        const b = nodes[j];
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const length = vectorLength(dx, dy, dz);
        if (!(length > 0.025 && length <= CELL * 1.9)) continue;
        const alignment = Math.abs((dx * (a.ax + b.ax) + dy * (a.ay + b.ay) + dz * (a.az + b.az))
          / (length * (vectorLength(a.ax + b.ax, a.ay + b.ay, a.az + b.az) || 1)));
        if (alignment < 0.18) continue;
        ligamentCandidates.push({a: i, b: j, x: dx / length, y: dy / length, z: dz / length,
          region: a.region, otherRegion: b.region, stiffness: 320, nonlinear: 4200,
          damping: 12, slack: 0.00004, limit: 16});
        ligamentDegree[i]++;
        ligamentDegree[j]++;
        break;
      }
    }
  }

  const internalLinks = makePackedLinks(internalCandidates, internalCandidates.length);
  const ligaments = makePackedLinks(ligamentCandidates, ligamentCandidates.length);
  const nodeCount = nodes.length;
  const anchor = new Int32Array(nodeCount);
  const nodeRegion = new Uint8Array(nodeCount);
  const nodeMass = new Float32Array(nodeCount);
  const nodeDisplacement = new Float32Array(nodeCount * 3);
  const nodeVelocity = new Float32Array(nodeCount * 3);
  const nodeForce = new Float32Array(nodeCount * 3);
  const nodeAwake = new Uint8Array(nodeCount);
  const nodeRestore = new Float32Array(nodeCount);
  const nodeDamping = new Float32Array(nodeCount);
  const nodeAttachment = new Float32Array(nodeCount);
  const nodeAttachmentDamping = new Float32Array(nodeCount);
  const baseRegionStiffness = new Float32Array(regionNames.length);
  for (let i = 0; i < nodeCount; i++) {
    const node = nodes[i];
    anchor[i] = node.anchor;
    nodeRegion[i] = node.region;
    nodeMass[i] = INTERNAL_PROFILE[regionNames[node.region]].mass;
  }

  const fasciaBase = Float32Array.from({length: fascia.count}, (_, i) => fascia.stiffness[i]);
  const internalBase = Float32Array.from({length: internalLinks.count}, (_, i) => internalLinks.stiffness[i]);
  const ligamentBase = Float32Array.from({length: ligaments.count}, (_, i) => ligaments.stiffness[i]);

  function tune(regionStiffness = baseRegionStiffness, firmnessScale = 1, elasticityScale = 1) {
    // Greater global elasticity means a more compliant connective network.
    const firmness = clamp(Number(firmnessScale) || 1, 0.1, 4);
    const elasticity = clamp(Number(elasticityScale) || 1, 0.25, 2);
    const scale = Math.sqrt(firmness / elasticity);
    for (let i = 0; i < fascia.count; i++) {
      const tissue = regionStiffness[fascia.region?.[i] ?? 0] ?? 0.5;
      fascia.stiffness[i] = fasciaBase[i] * (0.75 + 0.55 * tissue) * scale;
      fascia.nonlinear[i] = 950 * (0.8 + 0.4 * tissue) * scale;
    }
    for (let i = 0; i < internalLinks.count; i++) {
      const tissue = regionStiffness[nodeRegion[internalLinks.a[i]]] ?? 0.5;
      internalLinks.stiffness[i] = internalBase[i] * (0.75 + 0.55 * tissue) * scale;
      internalLinks.nonlinear[i] = 1150 * (0.8 + 0.4 * tissue) * scale;
    }
    for (let i = 0; i < ligaments.count; i++) {
      const tissue = ((regionStiffness[nodeRegion[ligaments.a[i]]] ?? 0.5)
        + (regionStiffness[nodeRegion[ligaments.b[i]]] ?? 0.5)) * 0.5;
      ligaments.stiffness[i] = ligamentBase[i] * (0.8 + 0.4 * tissue) * scale;
      ligaments.nonlinear[i] = 4200 * (0.8 + 0.4 * tissue) * scale;
    }
    for (let i = 0; i < nodeCount; i++) {
      const profile = INTERNAL_PROFILE[regionNames[nodeRegion[i]]];
      const tissue = regionStiffness[nodeRegion[i]] ?? 0.5;
      const factor = (0.8 + 0.4 * tissue) * scale;
      nodeRestore[i] = profile.restore * factor;
      nodeDamping[i] = profile.damping;
      nodeAttachment[i] = profile.attach * factor;
      nodeAttachmentDamping[i] = profile.attachDamping;
    }
  }

  // Region id is packed into each fascia record only during construction.
  const fasciaRegion = new Uint8Array(fascia.count);
  for (let i = 0; i < fascia.count; i++) fasciaRegion[i] = fasciaCandidates[i].region;
  fascia.region = fasciaRegion;
  baseRegionStiffness.fill(0.5);
  tune();

  let activeNodes = 0;
  let lastEnergy = 0;
  function applyAxialLinks(links, positions, velocities, force, active, dt, propagate) {
    for (let i = 0; i < links.count; i++) {
      const a = links.a[i], b = links.b[i];
      if (!active[a] && !active[b]) continue;
      if (propagate) { active[a] = 1; active[b] = 1; }
      const ao = a * 3, bo = b * 3, o = i * 3;
      const ax = links.axis[o], ay = links.axis[o + 1], az = links.axis[o + 2];
      const extension = (positions[bo] - positions[ao]) * ax
        + (positions[bo + 1] - positions[ao + 1]) * ay
        + (positions[bo + 2] - positions[ao + 2]) * az;
      const rate = (velocities[bo] - velocities[ao]) * ax
        + (velocities[bo + 1] - velocities[ao + 1]) * ay
        + (velocities[bo + 2] - velocities[ao + 2]) * az;
      const stretch = Math.max(0, extension - links.slack[i]);
      const viscous = extension > -links.slack[i] ? links.damping[i] * Math.max(0, rate) : 0;
      const magnitude = Math.min(links.limit[i],
        links.stiffness[i] * stretch + links.nonlinear[i] * stretch * stretch + viscous);
      if (magnitude <= 1e-7) continue;
      const fx = ax * magnitude, fy = ay * magnitude, fz = az * magnitude;
      force[ao] += fx; force[ao + 1] += fy; force[ao + 2] += fz;
      force[bo] -= fx; force[bo + 1] -= fy; force[bo + 2] -= fz;
    }
  }

  function step(dt, skinDisplacement, skinVelocity, awake, wake) {
    if (!(dt > 0)) return;
    // Surface fascia transfers only axial tension and is skipped unless at
    // least one endpoint is already in the skin's active set.
    for (let i = 0; i < fascia.count; i++) {
      const a = fascia.a[i], b = fascia.b[i];
      if (!awake[a] && !awake[b]) continue;
      const ao = a * 3, bo = b * 3, o = i * 3;
      const ax = fascia.axis[o], ay = fascia.axis[o + 1], az = fascia.axis[o + 2];
      const extension = (skinDisplacement[bo] - skinDisplacement[ao]) * ax
        + (skinDisplacement[bo + 1] - skinDisplacement[ao + 1]) * ay
        + (skinDisplacement[bo + 2] - skinDisplacement[ao + 2]) * az;
      const rate = (skinVelocity[bo] - skinVelocity[ao]) * ax
        + (skinVelocity[bo + 1] - skinVelocity[ao + 1]) * ay
        + (skinVelocity[bo + 2] - skinVelocity[ao + 2]) * az;
      const stretch = Math.max(0, extension - fascia.slack[i]);
      const viscous = extension > -fascia.slack[i] ? fascia.damping[i] * Math.max(0, rate) : 0;
      const magnitude = Math.min(fascia.limit[i],
        fascia.stiffness[i] * stretch + fascia.nonlinear[i] * stretch * stretch + viscous);
      if (magnitude <= 1e-7) continue;
      const impulse = magnitude * dt;
      const fx = fascia.axis[o] * impulse, fy = fascia.axis[o + 1] * impulse, fz = fascia.axis[o + 2] * impulse;
      skinVelocity[ao] += fx; skinVelocity[ao + 1] += fy; skinVelocity[ao + 2] += fz;
      skinVelocity[bo] -= fx; skinVelocity[bo + 1] -= fy; skinVelocity[bo + 2] -= fz;
      wake(a);
      wake(b);
    }

    if (!nodeCount) return;
    nodeForce.fill(0);
    nodeAwake.fill(0);
    activeNodes = 0;
    for (let i = 0; i < nodeCount; i++) {
      const a = anchor[i], o = i * 3;
      const d = nodeDisplacement[o] ** 2 + nodeDisplacement[o + 1] ** 2 + nodeDisplacement[o + 2] ** 2;
      const v = nodeVelocity[o] ** 2 + nodeVelocity[o + 1] ** 2 + nodeVelocity[o + 2] ** 2;
      if (awake[a] || d > ACTIVE_DISPLACEMENT_SQ || v > ACTIVE_VELOCITY_SQ) {
        nodeAwake[i] = 1;
        activeNodes++;
      }
    }
    applyAxialLinks(internalLinks, nodeDisplacement, nodeVelocity, nodeForce, nodeAwake, dt, true);
    applyAxialLinks(ligaments, nodeDisplacement, nodeVelocity, nodeForce, nodeAwake, dt, true);

    let energy = 0;
    for (let i = 0; i < nodeCount; i++) {
      if (!nodeAwake[i]) continue;
      const o = i * 3, a = anchor[i], skin = a * 3;
      const mass = nodeMass[i];
      const k = nodeAttachment[i], c = nodeAttachmentDamping[i];
      const rx = skinDisplacement[skin] - nodeDisplacement[o];
      const ry = skinDisplacement[skin + 1] - nodeDisplacement[o + 1];
      const rz = skinDisplacement[skin + 2] - nodeDisplacement[o + 2];
      const rvx = skinVelocity[skin] - nodeVelocity[o];
      const rvy = skinVelocity[skin + 1] - nodeVelocity[o + 1];
      const rvz = skinVelocity[skin + 2] - nodeVelocity[o + 2];
      const fx = k * rx + c * rvx;
      const fy = k * ry + c * rvy;
      const fz = k * rz + c * rvz;
      nodeForce[o] += fx;
      nodeForce[o + 1] += fy;
      nodeForce[o + 2] += fz;
      skinVelocity[skin] -= fx * dt * SKIN_REACTION;
      skinVelocity[skin + 1] -= fy * dt * SKIN_REACTION;
      skinVelocity[skin + 2] -= fz * dt * SKIN_REACTION;
      if (fx * fx + fy * fy + fz * fz > 1e-8) wake(a);

      const ax = (nodeForce[o] - nodeRestore[i] * nodeDisplacement[o]
        - nodeDamping[i] * nodeVelocity[o]) / mass;
      const ay = (nodeForce[o + 1] - nodeRestore[i] * nodeDisplacement[o + 1]
        - nodeDamping[i] * nodeVelocity[o + 1]) / mass;
      const az = (nodeForce[o + 2] - nodeRestore[i] * nodeDisplacement[o + 2]
        - nodeDamping[i] * nodeVelocity[o + 2]) / mass;
      nodeVelocity[o] += ax * dt;
      nodeVelocity[o + 1] += ay * dt;
      nodeVelocity[o + 2] += az * dt;
      nodeDisplacement[o] += nodeVelocity[o] * dt;
      nodeDisplacement[o + 1] += nodeVelocity[o + 1] * dt;
      nodeDisplacement[o + 2] += nodeVelocity[o + 2] * dt;
      const displacementSq = nodeDisplacement[o] ** 2 + nodeDisplacement[o + 1] ** 2 + nodeDisplacement[o + 2] ** 2;
      const velocitySq = nodeVelocity[o] ** 2 + nodeVelocity[o + 1] ** 2 + nodeVelocity[o + 2] ** 2;
      energy = Math.max(energy, displacementSq, velocitySq * 0.0025);
      if (!awake[a] && displacementSq < SLEEP_DISPLACEMENT_SQ && velocitySq < SLEEP_VELOCITY_SQ) {
        nodeDisplacement[o] = nodeDisplacement[o + 1] = nodeDisplacement[o + 2] = 0;
        nodeVelocity[o] = nodeVelocity[o + 1] = nodeVelocity[o + 2] = 0;
      }
    }
    lastEnergy = energy;
  }

  function reset() {
    nodeDisplacement.fill(0);
    nodeVelocity.fill(0);
    nodeForce.fill(0);
    nodeAwake.fill(0);
    activeNodes = 0;
    lastEnergy = 0;
  }

  function internalDisplacementAt(index, target = [0, 0, 0]) {
    if (!Number.isInteger(index) || index < 0 || index >= nodeCount) {
      throw new RangeError('Internal structure node index is outside the generated network.');
    }
    const o = index * 3;
    target[0] = nodeDisplacement[o];
    target[1] = nodeDisplacement[o + 1];
    target[2] = nodeDisplacement[o + 2];
    return target;
  }

  function anchorAt(index) {
    if (!Number.isInteger(index) || index < 0 || index >= nodeCount) {
      throw new RangeError('Internal structure node index is outside the generated network.');
    }
    return anchor[index];
  }

  return {
    step,
    tune,
    reset,
    internalDisplacementAt,
    anchorAt,
    get metrics() {
      return {
        fasciaLinks: fascia.count,
        internalNodes: nodeCount,
        internalLinks: internalLinks.count,
        ligamentLinks: ligaments.count,
        activeInternalNodes: activeNodes,
        internalEnergy: lastEnergy
      };
    }
  };
}
