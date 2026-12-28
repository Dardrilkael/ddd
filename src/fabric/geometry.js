import * as THREE from 'three';
import {fitSkirtSampler} from './body-fit.js';

export const SKIRT_RADIAL_SEGMENTS = 576;
export const SKIRT_VERTICAL_SEGMENTS = 36;
export const DRAPE_PROFILE_SAMPLES = 18;
export const DRAPE_VERTICAL_SEGMENTS = 18;
export const HOSIERY_RADIAL_SEGMENTS = 128;
export const HOSIERY_VERTICAL_SEGMENTS = 184;
// Fitted legwear rests this far outside the leg skin along its normal.
export const HOSIERY_SKIN_GAP = 0.006;

const TAU = Math.PI * 2;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

function makeIndexedGrid(uSegments, vSegments, sample, {reverse = false} = {}) {
  const columns = uSegments + 1;
  const count = columns * (vSegments + 1);
  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const indices = new Uint32Array(uSegments * vSegments * 6);
  const point = new THREE.Vector3();

  for (let row = 0; row <= vSegments; row++) {
    const v = row / vSegments;
    for (let column = 0; column <= uSegments; column++) {
      const u = column / uSegments;
      const index = row * columns + column;
      sample(u, v, point);
      point.toArray(positions, index * 3);
      uvs[index * 2] = u;
      uvs[index * 2 + 1] = v;
    }
  }

  let cursor = 0;
  for (let row = 0; row < vSegments; row++) {
    for (let column = 0; column < uSegments; column++) {
      const a = row * columns + column;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      if (reverse) indices.set([a, c, b, b, c, d], cursor);
      else indices.set([a, c, b, b, c, d], cursor);
      cursor += 6;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function smoothProfile(t, points) {
  if (t <= points[0][0]) return points[0][1];
  if (t >= points.at(-1)[0]) return points.at(-1)[1];
  let index = 0;
  while (index + 1 < points.length && points[index + 1][0] < t) index++;
  const [x0, y0] = points[index];
  const [x1, y1] = points[index + 1];
  const u = clamp((t - x0) / (x1 - x0), 0, 1);
  const h = x1 - x0;
  const m0 = index === 0 ? (y1 - y0) / h
    : (y1 - points[index - 1][1]) / (x1 - points[index - 1][0]);
  const m1 = index + 2 >= points.length ? (y1 - y0) / h
    : (points[index + 2][1] - y0) / (points[index + 2][0] - x0);
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * y0
    + (u3 - 2 * u2 + u) * h * m0
    + (-2 * u3 + 3 * u2) * y1
    + (u3 - u2) * h * m1;
}

/**
 * Fabric's skirt is a high-resolution periodic surface driven by a much
 * smaller drape lattice. The 576 x 36 render grid and the shared sampler keep
 * the rendered garment and its simulation rest state on the same surface.
 */
export function sampleSkirtSurface(u, v, options = {}, target = new THREE.Vector3()) {
  const {
    topRadius = 0.68,
    hemRadius = 1.02,
    depthScale = 0.86,
    length = 0.94,
    waistDrop = 0.10,
    pleats = 28,
    pleatDepth = 0.027,
    cut = 0
  } = options;
  const angle = u * TAU;
  const t = clamp(v, 0, 1);
  const taper = Math.pow(t, 0.68);
  const phase = angle * pleats + 0.17 * Math.sin(angle * 2.0) + 0.22 * t;
  const fold = Math.cos(phase);
  const secondaryFold = Math.sin(angle * pleats * 0.5 + t * 2.4);
  const baseRadius = lerp(topRadius, hemRadius, t);
  const radialPleat = pleatDepth * taper * fold;
  const drapeWave = 0.012 * t * Math.sin(angle * 3.0 + 1.8 * t);
  const radius = baseRadius + radialPleat + drapeWave;
  const asymmetry = 1 + 0.018 * Math.sin(angle * 2.0 + 0.4) * t;

  let x = Math.cos(angle) * radius * asymmetry;
  let y = Math.sin(angle) * radius * depthScale * (1 + 0.012 * Math.sin(angle * 4));
  let z = waistDrop - length * t
    + 0.012 * Math.pow(t, 3) * secondaryFold;

  if (cut === 1) {
    // A slightly fuller A-line profile, used by the second garment cut.
    x *= 1 + 0.075 * t;
    y *= 1 + 0.075 * t;
  } else if (cut === 2) {
    // A straighter, heavier skirt.
    x *= 1 - 0.035 * t;
    y *= 1 - 0.035 * t;
  }

  return target.set(x, y, z);
}

export function createSkirtSurface(options = {}) {
  const plain = (u, v, target = new THREE.Vector3()) => sampleSkirtSurface(u, v, options, target);
  const sample = options.outline ? fitSkirtSampler(plain, options.outline) : plain;
  const geometry = makeIndexedGrid(
    options.radialSegments ?? SKIRT_RADIAL_SEGMENTS,
    options.verticalSegments ?? SKIRT_VERTICAL_SEGMENTS,
    sample
  );
  geometry.name = 'Fabric-style skirt surface · 576 × 36';
  geometry.userData.fabric = {
    kind: 'skirt',
    radialSegments: options.radialSegments ?? SKIRT_RADIAL_SEGMENTS,
    verticalSegments: options.verticalSegments ?? SKIRT_VERTICAL_SEGMENTS,
    cut: options.cut ?? 0
  };

  const bodyRadiusAt = t => smoothProfile(clamp(t, 0, 1), [
    [0, 0.615], [0.18, 0.605], [0.42, 0.535],
    [0.67, 0.435], [0.86, 0.335], [1, 0.285]
  ]);

  // A fitted skirt collides with the measured outline instead of a circle.
  // "contact" may follow a posed body while the rest shape stays fitted to "outline".
  const contact = options.contact ?? options.outline;
  const contactRadiusAt = contact
    ? (x, y, z) => contact.radiusAt(x, y, z) + 0.022
    : null;

  return {geometry, sample, bodyRadiusAt, contactRadiusAt};
}

const THIGH_PROFILE = [
  [0, 0.392], [0.16, 0.382], [0.34, 0.355],
  [0.58, 0.315], [0.82, 0.266], [1, 0.238]
];
const CALF_PROFILE = [
  [0, 0.238], [0.18, 0.268], [0.38, 0.292],
  [0.55, 0.276], [0.76, 0.205], [0.94, 0.132], [1, 0.116]
];

function transformPoint(array, index, matrix, target) {
  const offset = index * 3;
  const x = array[offset], y = array[offset + 1], z = array[offset + 2];
  const e = matrix.elements;
  return target.set(
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14]
  );
}

/**
 * Each legwear panel is generated as its own 128 x 184 parameterized surface.
 * This version fits the same style of continuous leg chart to the studio's
 * articulated hip/knee/ankle pivots, and stores three influence weights so
 * the cloth follows those pivots without depending on a particular GLB.
 */
export function createLegSurface({side, bodyGroup, hip, knee, ankle, fit = null, radialSegments = HOSIERY_RADIAL_SEGMENTS, verticalSegments = HOSIERY_VERTICAL_SEGMENTS}) {
  if (![-1, 1].includes(side)) throw new RangeError('Leg side must be -1 or +1.');
  if (!bodyGroup || !hip || !knee || !ankle) {
    throw new Error('A hosiery leg needs its body group and hip, knee and ankle pivots.');
  }

  bodyGroup.updateMatrixWorld(true);
  const bodyInverse = bodyGroup.matrixWorld.clone().invert();
  const bones = [hip, knee, ankle];
  const bindLocal = bones.map(bone => bodyInverse.clone().multiply(bone.matrixWorld));
  const bindInverse = bindLocal.map(matrix => matrix.clone().invert());
  const columns = radialSegments + 1;
  const count = columns * (verticalSegments + 1);
  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const weights = new Float32Array(count * 3);
  const indices = new Uint32Array(radialSegments * verticalSegments * 6);
  const local = new THREE.Vector3();
  const world = new THREE.Vector3();
  const bodyPoint = new THREE.Vector3();

  for (let row = 0; row <= verticalSegments; row++) {
    const v = row / verticalSegments;
    const isThigh = v <= 0.5;
    const isCalf = v > 0.5 && v <= 0.92;
    const segmentT = isThigh ? v / 0.5
      : isCalf ? (v - 0.5) / 0.42
        : (v - 0.92) / 0.08;

    for (let column = 0; column <= radialSegments; column++) {
      const u = column / radialSegments;
      const angle = u * TAU;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      let boneIndex;
      let radiusX;
      let radiusY;

      if (isThigh) {
        boneIndex = 0;
        radiusX = smoothProfile(segmentT, THIGH_PROFILE) * 1.035;
        radiusY = radiusX * 0.79;
        local.set(c * radiusX, s * radiusY, -1.55 * segmentT);
      } else if (isCalf) {
        boneIndex = 1;
        radiusX = smoothProfile(segmentT, CALF_PROFILE) * 1.045;
        radiusY = radiusX * 0.78;
        local.set(c * radiusX, s * radiusY, -1.58 * segmentT);
      } else {
        boneIndex = 2;
        const footT = segmentT;
        radiusX = 0.128 * (1 - 0.38 * footT);
        radiusY = 0.125 * (1 - 0.32 * footT);
        local.set(c * radiusX, 0.045 + 0.60 * footT + s * radiusY, -0.035 - 0.13 * footT);
      }

      world.copy(local).applyMatrix4(bones[boneIndex].matrixWorld);
      bodyPoint.copy(world).applyMatrix4(bodyInverse);
      const index = row * columns + column;
      if (fit) bodyPoint.fromBufferAttribute(fit.getAttribute('position'), index);
      bodyPoint.toArray(positions, index * 3);
      uvs[index * 2] = u;
      uvs[index * 2 + 1] = fit ? fit.getAttribute('uv').getY(index) : v;

      let hipWeight = 0, kneeWeight = 0, ankleWeight = 0;
      // The supplied legwear chart runs foot-to-hip, while the generated tube runs hip-to-foot.
      if (fit) {
        const z = bodyPoint.z;
        const kneeZ = bindLocal[1].elements[14];
        const ankleZ = bindLocal[2].elements[14];
        hipWeight = smoothProfile((z - kneeZ + 0.12) / 0.24, [[0, 0], [1, 1]]);
        ankleWeight = smoothProfile((ankleZ + 0.1 - z) / 0.2, [[0, 0], [1, 1]]);
        kneeWeight = 1 - hipWeight - ankleWeight;
      } else if (v < 0.44) hipWeight = 1;
      else if (v < 0.56) {
        kneeWeight = smoothProfile((v - 0.44) / 0.12, [[0, 0], [1, 1]]);
        hipWeight = 1 - kneeWeight;
      } else if (v < 0.90) kneeWeight = 1;
      else if (v < 0.98) {
        ankleWeight = smoothProfile((v - 0.90) / 0.08, [[0, 0], [1, 1]]);
        kneeWeight = 1 - ankleWeight;
      } else ankleWeight = 1;

      weights[index * 3] = hipWeight;
      weights[index * 3 + 1] = kneeWeight;
      weights[index * 3 + 2] = ankleWeight;
    }
  }

  let cursor = 0;
  for (let row = 0; row < verticalSegments; row++) {
    for (let column = 0; column < radialSegments; column++) {
      const a = row * columns + column;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      // The tube's outward normal points away from the centre of each leg.
      indices.set([a, b, c, b, d, c], cursor);
      cursor += 6;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('fabricWeights', new THREE.BufferAttribute(weights, 3));
  // Reuse supplied legwear topology, omitting rows already covered by the foot mesh.
  geometry.setIndex(new THREE.BufferAttribute(
    fit ? fit.index.array.slice(fit.drawRange.start) : indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  geometry.name = side < 0 ? 'Left hosiery surface · 128 × 184' : 'Right hosiery surface · 128 × 184';
  geometry.userData.fabric = {kind: 'hosiery', side, radialSegments, verticalSegments};

  const normal = new THREE.Vector3();
  const clothRest = positions.slice();
  const normalAttribute = (fit ?? geometry).getAttribute('normal');
  for (let index = 0; index < count; index++) {
    normal.fromBufferAttribute(normalAttribute, index).normalize().multiplyScalar(fit ? HOSIERY_SKIN_GAP : 0.010);
    clothRest[index * 3] += normal.x;
    clothRest[index * 3 + 1] += normal.y;
    clothRest[index * 3 + 2] += normal.z;
  }

  return {
    geometry,
    clothRest,
    restPositions: positions.slice(),
    weights,
    bindInverse,
    bones,
    side,
    radialSegments,
    verticalSegments
  };
}

export function computeBoneDeformationMatrices(bodyGroup, leg) {
  bodyGroup.updateMatrixWorld(true);
  const bodyInverse = bodyGroup.matrixWorld.clone().invert();
  return leg.bones.map((bone, index) => bodyInverse.clone()
    .multiply(bone.matrixWorld)
    .multiply(leg.bindInverse[index]));
}

export function transformWeightedPoint(rest, index, weights, matrices, target = new THREE.Vector3()) {
  const offset = index * 3;
  const base = new THREE.Vector3(rest[offset], rest[offset + 1], rest[offset + 2]);
  const a = base.clone().applyMatrix4(matrices[0]);
  const b = base.clone().applyMatrix4(matrices[1]);
  const c = base.clone().applyMatrix4(matrices[2]);
  const w0 = weights[offset], w1 = weights[offset + 1], w2 = weights[offset + 2];
  return target.set(
    a.x * w0 + b.x * w1 + c.x * w2,
    a.y * w0 + b.y * w1 + c.y * w2,
    a.z * w0 + b.z * w1 + c.z * w2
  );
}
