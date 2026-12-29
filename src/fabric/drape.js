import * as THREE from 'three';
import {
  DRAPE_PROFILE_SAMPLES,
  DRAPE_VERTICAL_SEGMENTS
} from './geometry.js';
import {computeNormals} from './fast-normals.js';

const FIXED_STEP = 1 / 90;
const clamp = THREE.MathUtils.clamp;

/**
 * Fixed-step cloth solver for a periodic garment surface.
 *
 * A low-resolution particle lattice drives the higher-resolution render mesh.
 * Optional fold-profile anchors distribute particles around the garment while
 * keeping simulation and rendering on the same rest-surface sampler.
 */
export function createDrape({
  THREE: Three = THREE,
  mesh,
  sampleSurface,
  bodyRadiusAt = () => 0,
  contactRadiusAt = null,
  material = {},
  profileAnchors = null,
  profileSubdivisions = 18,
  segments: requestedSegments = null,
  rows = DRAPE_VERTICAL_SEGMENTS
}) {
  if (!mesh?.geometry?.attributes?.position || !mesh.geometry.attributes.uv) {
    throw new Error('The drape solver requires an indexed garment mesh with UVs.');
  }
  if (typeof sampleSurface !== 'function') {
    throw new Error('The drape solver requires the same rest-surface sampler used by the render mesh.');
  }

  if (!Number.isInteger(profileSubdivisions) || profileSubdivisions < 1) {
    throw new Error('The drape profile subdivision count must be a positive integer.');
  }
  const profileMap = Array.isArray(profileAnchors) ? profileAnchors.map(Number) : null;
  if (profileMap) {
    if (profileMap.length < 2 || profileMap[0] !== 0 ||
        profileMap.some((value, index) => !Number.isFinite(value) ||
          (index > 0 && value <= profileMap[index - 1])) ||
        profileMap.at(-1) >= 1) {
      throw new Error('Drape profile anchors must be increasing finite values in [0, 1), starting at zero.');
    }
  }
  const segments = requestedSegments ?? (
    profileMap ? profileMap.length * profileSubdivisions
      : DRAPE_PROFILE_SAMPLES * DRAPE_VERTICAL_SEGMENTS
  );
  if (!Number.isInteger(segments) || segments < 3) {
    throw new Error('The drape solver requires at least three circumferential segments.');
  }
  const vertexCount = segments * (rows + 1);
  const rest = new Float32Array(vertexCount * 3);
  const current = new Float32Array(vertexCount * 3);
  const previous = new Float32Array(vertexCount * 3);
  const inverseMass = new Float32Array(vertexCount);
  const rowFraction = new Float32Array(vertexCount);
  const constraints = [];
  const constraintsIndex = [];
  const constraintsLength = [];
  const constraintsStiffness = [];
  // Particles the body pushed back out during the current step, and how far
  // each one had pressed in. Shared with the soft skin as garment pressure.
  const contactIndex = new Int32Array(vertexCount);
  const contactDepth = new Float32Array(vertexCount);
  const contactSeen = new Int32Array(vertexCount);
  let contactCount = 0;
  let contactStamp = 0;
  const uv = mesh.geometry.attributes.uv;
  const positionAttribute = mesh.geometry.attributes.position;
  const meshVertexCount = positionAttribute.count;
  const vertexMap = new Uint32Array(meshVertexCount * 4);
  const vertexWeights = new Float32Array(meshVertexCount * 4);
  const point = new Three.Vector3();

  const indexOf = (column, row) => row * segments + ((column % segments) + segments) % segments;
  const profileCoordinate = column => {
    if (!profileMap) return column / segments;
    const foldCount = profileMap.length;
    const interval = Math.floor(column / foldCount);
    return (interval + profileMap[column % foldCount]) / profileSubdivisions;
  };

  for (let row = 0; row <= rows; row++) {
    const v = row / rows;
    for (let column = 0; column < segments; column++) {
      const index = indexOf(column, row);
      const offset = index * 3;
      sampleSurface(profileCoordinate(column), v, point);
      point.toArray(rest, offset);
      current.set(rest.subarray(offset, offset + 3), offset);
      previous.set(rest.subarray(offset, offset + 3), offset);
      rowFraction[index] = v;
      // The waist ring is anchored to the pelvis. Lower rows have a smooth
      // Increase particle freedom smoothly from the anchored waist to the hem.
      inverseMass[index] = row === 0 ? 0 : clamp((0.97 - v) * 7, 0.24, 1);
    }
  }

  function addConstraint(a, b, stiffness) {
    const ai = a * 3, bi = b * 3;
    const dx = rest[bi] - rest[ai];
    const dy = rest[bi + 1] - rest[ai + 1];
    const dz = rest[bi + 2] - rest[ai + 2];
    constraints.push({
      a, b,
      length: Math.hypot(dx, dy, dz),
      stiffness
    });
  }

  const bend = material.bend ?? 1;
  const profileSamples = profileMap?.length ?? DRAPE_PROFILE_SAMPLES;
  for (let row = 0; row <= rows; row++) {
    for (let column = 0; column < segments; column++) {
      const here = indexOf(column, row);
      addConstraint(here, indexOf(column + 1, row), 0.86);
      addConstraint(here, indexOf(column + 2, row), 0.21 * bend);
      // Longitudinal links preserve the circumferential fold cadence
      // solver, rather than turning the skirt into an unconstrained tube.
      addConstraint(here, indexOf(column + profileSamples, row), 0.042);
      if (row < rows) {
        addConstraint(here, indexOf(column, row + 1), 0.95);
        addConstraint(here, indexOf(column + 1, row + 1), 0.38);
        addConstraint(here, indexOf(column - 1, row + 1), 0.38);
      }
      if (row < rows - 1) {
        addConstraint(here, indexOf(column, row + 2), 0.35 * bend);
      }
    }
  }

  for (const constraint of constraints) {
    constraintsIndex.push(constraint.a, constraint.b);
    constraintsLength.push(constraint.length);
    constraintsStiffness.push(constraint.stiffness);
  }
  // The solver reads these: offsets into the particle array and mass shares.
  const linkAt = Uint32Array.from(constraintsIndex, index => index * 3);
  const linkLength = Float64Array.from(constraintsLength);
  const linkStiffness = Float64Array.from(constraintsStiffness);
  const linkShare = new Float64Array(constraints.length * 2);
  constraints.forEach(({a, b}, i) => {
    const sum = inverseMass[a] + inverseMass[b];
    if (sum > 0) linkShare.set([inverseMass[a] / sum, inverseMass[b] / sum], i * 2);
  });

  for (let vertex = 0; vertex < meshVertexCount; vertex++) {
    const u = ((uv.getX(vertex) % 1) + 1) % 1;
    const v = clamp(uv.getY(vertex), 0, 1);
    const y = v * rows;
    const row = Math.min(rows - 1, Math.floor(y));
    const fy = y - row;
    let column;
    let fx;
    if (profileMap) {
      const x = Math.min(profileSubdivisions, u * profileSubdivisions);
      const interval = Math.min(profileSubdivisions - 1, Math.floor(x));
      const withinInterval = x - interval;
      let anchor = 0;
      while (anchor + 1 < profileMap.length && profileMap[anchor + 1] < withinInterval) anchor++;
      const nextAnchor = profileMap[anchor + 1] ?? 1;
      column = interval * profileMap.length + anchor;
      fx = clamp((withinInterval - profileMap[anchor]) / (nextAnchor - profileMap[anchor]), 0, 1);
    } else {
      const x = u * segments;
      column = Math.floor(x) % segments;
      fx = x - Math.floor(x);
    }
    const base = vertex * 4;
    vertexMap[base] = indexOf(column, row);
    vertexMap[base + 1] = indexOf(column + 1, row);
    vertexMap[base + 2] = indexOf(column, row + 1);
    vertexMap[base + 3] = indexOf(column + 1, row + 1);
    vertexWeights[base] = (1 - fx) * (1 - fy);
    vertexWeights[base + 1] = fx * (1 - fy);
    vertexWeights[base + 2] = (1 - fx) * fy;
    vertexWeights[base + 3] = fx * fy;
  }

  const drag = {
    active: false,
    point: new Three.Vector3(),
    origin: new Three.Vector3(),
    pins: []
  };
  let accumulator = 0;
  let elapsed = 0;
  let active = false;
  let disposed = false;
  let geometryDirty = true;

  function pinWaist() {
    for (let column = 0; column < segments; column++) {
      const offset = indexOf(column, 0) * 3;
      current[offset] = rest[offset];
      current[offset + 1] = rest[offset + 1];
      current[offset + 2] = rest[offset + 2];
      previous[offset] = rest[offset];
      previous[offset + 1] = rest[offset + 1];
      previous[offset + 2] = rest[offset + 2];
    }
  }

  function resolveBodyContact() {
    for (let row = 1; row <= rows; row++) {
      const t = row / rows;
      const minimumRadius = Math.max(0, bodyRadiusAt(t));
      if (!minimumRadius && !contactRadiusAt) continue;
      for (let column = 0; column < segments; column++) {
        const index = indexOf(column, row);
        const offset = index * 3;
        const x = current[offset];
        const y = current[offset + 1];
        const radial = Math.hypot(x, y);
        const minimum = contactRadiusAt ? contactRadiusAt(x, y, current[offset + 2]) : minimumRadius;
        if (radial >= minimum || radial < 1e-7) continue;
        const depth = minimum - radial;
        if (contactSeen[index] !== contactStamp) {
          contactSeen[index] = contactStamp;
          contactIndex[contactCount++] = index;
          contactDepth[index] = depth;
        } else if (depth > contactDepth[index]) {
          contactDepth[index] = depth;
        }
        const scale = minimum / radial;
        current[offset] = x * scale;
        current[offset + 1] = y * scale;
      }
    }
  }

  function applyPins() {
    if (!drag.active) return;
    for (const pin of drag.pins) {
      const offset = pin.index * 3;
      const weight = pin.weight;
      current[offset] += (pin.x - current[offset]) * weight;
      current[offset + 1] += (pin.y - current[offset + 1]) * weight;
      current[offset + 2] += (pin.z - current[offset + 2]) * weight;
    }
  }

  function integrate(dt, wind) {
    elapsed += dt;
    const materialWind = material.wind ?? 1;
    const gust = wind * materialWind;
    const windX = 0.62 * Math.sin(elapsed * 0.73) + 0.31;
    const windY = 0.46 * Math.cos(elapsed * 0.51);
    const damping = Math.exp(-dt * 3.85 * (material.drag ?? 1));
    const restore = (material.restore ?? 1) * 4.4;
    const mass = material.mass ?? material.m ?? 1;

    for (let index = 0; index < vertexCount; index++) {
      const weight = inverseMass[index];
      if (weight === 0) continue;
      const offset = index * 3;
      const x = current[offset], y = current[offset + 1], z = current[offset + 2];
      const vx = (x - previous[offset]) * damping;
      const vy = (y - previous[offset + 1]) * damping;
      const vz = (z - previous[offset + 2]) * damping;
      const t = rowFraction[index];
      const flutter = 0.72 + 0.28 * Math.sin(elapsed * 2.1 + (index % segments) * 0.11 + t);
      const localWind = gust * flutter * t;
      const ax = localWind * windX / mass + (rest[offset] - x) * restore * 0.08;
      const ay = localWind * windY / mass + (rest[offset + 1] - y) * restore * 0.08;
      const az = -7.15 + (rest[offset + 2] - z) * restore * 0.06;
      previous[offset] = x;
      previous[offset + 1] = y;
      previous[offset + 2] = z;
      current[offset] = x + vx + ax * dt * dt;
      current[offset + 1] = y + vy + ay * dt * dt;
      current[offset + 2] = z + vz + az * dt * dt;
    }

    // Three alternating passes are sufficient for this profile grid and
    // preserve the same horizontal, diagonal and longitudinal link families.
    contactStamp++;
    contactCount = 0;
    for (let pass = 0; pass < 3; pass++) {
      const reverse = pass % 2 === 1;
      for (let step = 0; step < linkLength.length; step++) {
        const link = reverse ? linkLength.length - 1 - step : step;
        const ai = linkAt[link * 2], bi = linkAt[link * 2 + 1];
        const dx = current[bi] - current[ai];
        const dy = current[bi + 1] - current[ai + 1];
        const dz = current[bi + 2] - current[ai + 2];
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (distance < 1e-7) continue;
        const sa = linkShare[link * 2], sb = linkShare[link * 2 + 1];
        const correction = (distance - linkLength[link]) / distance * linkStiffness[link];
        const cx = dx * correction, cy = dy * correction, cz = dz * correction;
        current[ai] += cx * sa;
        current[ai + 1] += cy * sa;
        current[ai + 2] += cz * sa;
        current[bi] -= cx * sb;
        current[bi + 1] -= cy * sb;
        current[bi + 2] -= cz * sb;
      }
      pinWaist();
      applyPins();
      resolveBodyContact();
    }
    geometryDirty = true;
  }

  function flush() {
    if (disposed || !geometryDirty) return;
    const output = positionAttribute.array;
    for (let vertex = 0; vertex < meshVertexCount; vertex++) {
      const base = vertex * 4;
      const p0 = vertexMap[base] * 3;
      const p1 = vertexMap[base + 1] * 3;
      const p2 = vertexMap[base + 2] * 3;
      const p3 = vertexMap[base + 3] * 3;
      const w0 = vertexWeights[base];
      const w1 = vertexWeights[base + 1];
      const w2 = vertexWeights[base + 2];
      const w3 = vertexWeights[base + 3];
      const out = vertex * 3;
      output[out] = current[p0] * w0 + current[p1] * w1 + current[p2] * w2 + current[p3] * w3;
      output[out + 1] = current[p0 + 1] * w0 + current[p1 + 1] * w1 + current[p2 + 1] * w2 + current[p3 + 1] * w3;
      output[out + 2] = current[p0 + 2] * w0 + current[p1 + 2] * w1 + current[p2 + 2] * w2 + current[p3 + 2] * w3;
    }
    positionAttribute.needsUpdate = true;
    computeNormals(mesh.geometry);
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeBoundingSphere();
    geometryDirty = false;
  }

  function begin(localPoint) {
    if (disposed) return false;
    drag.pins.length = 0;
    let nearest = -1;
    let nearestDistance = Infinity;
    const radiusSq = 0.13 * 0.13;
    for (let index = 0; index < vertexCount; index++) {
      if (inverseMass[index] <= 0) continue;
      const offset = index * 3;
      const dx = current[offset] - localPoint.x;
      const dy = current[offset + 1] - localPoint.y;
      const dz = current[offset + 2] - localPoint.z;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq < nearestDistance) {
        nearestDistance = distanceSq;
        nearest = index;
      }
      if (distanceSq <= radiusSq) {
        const weight = 0.62 * Math.exp(-distanceSq / 0.0048);
        drag.pins.push({
          index,
          x: current[offset], y: current[offset + 1], z: current[offset + 2],
          weight
        });
      }
    }
    if (nearest < 0 || nearestDistance > 0.22 * 0.22) return false;
    if (!drag.pins.length) {
      const offset = nearest * 3;
      drag.pins.push({
        index: nearest,
        x: current[offset], y: current[offset + 1], z: current[offset + 2],
        weight: 0.7
      });
    }
    drag.active = true;
    drag.origin.copy(localPoint);
    drag.point.copy(localPoint);
    active = true;
    return true;
  }

  function move(localPoint) {
    if (!drag.active) return;
    drag.point.copy(localPoint);
    const dx = localPoint.x - drag.origin.x;
    const dy = localPoint.y - drag.origin.y;
    const dz = localPoint.z - drag.origin.z;
    for (const pin of drag.pins) {
      pin.x += dx;
      pin.y += dy;
      pin.z += dz;
    }
    drag.origin.copy(localPoint);
  }

  function release() {
    drag.active = false;
    drag.pins.length = 0;
  }

  function pinPosition(target = new Three.Vector3()) {
    if (!drag.pins.length) return null;
    target.set(0, 0, 0);
    let sum = 0;
    for (const pin of drag.pins) {
      const offset = pin.index * 3;
      const w = pin.weight;
      target.x += current[offset] * w;
      target.y += current[offset + 1] * w;
      target.z += current[offset + 2] * w;
      sum += w;
    }
    if (sum > 0) target.multiplyScalar(1 / sum);
    return target;
  }

  function reset() {
    current.set(rest);
    previous.set(rest);
    accumulator = 0;
    elapsed = 0;
    release();
    active = false;
    geometryDirty = true;
    flush();
  }

  function step(deltaSeconds, wind = 0.55) {
    if (disposed) return;
    accumulator += Math.min(Math.max(deltaSeconds, 0), 0.055);
    let iterations = 0;
    while (accumulator >= FIXED_STEP && iterations < 6) {
      integrate(FIXED_STEP, clamp(Number(wind) || 0, 0, 1));
      accumulator -= FIXED_STEP;
      iterations++;
    }
    if (iterations) flush();
    active = drag.active || accumulator > 0;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    constraints.length = 0;
    geometryDirty = false;
  }

  flush();
  return {
    begin,
    move,
    step,
    flush,
    reset,
    pinPosition,
    release,
    dispose,
    get active() { return active; },
    get pinned() { return drag.active; },
    get particleCount() { return vertexCount; },
    get constraintCount() { return constraints.length; },
    get positions() { return current; },
    get restPositions() { return rest; },
    get contacts() { return {indices: contactIndex, depths: contactDepth, count: contactCount}; },
    get rows() { return rows; },
    get segments() { return segments; }
  };
}
