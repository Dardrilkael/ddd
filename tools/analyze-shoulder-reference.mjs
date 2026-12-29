#!/usr/bin/env node
/**
 * Quantitative shoulder-girdle analysis of the rigged reference GLB.
 *
 * Reports rig landmarks, skin-weight ownership, humeral-axis sections,
 * horizontal shoulder breadth and lateral sagittal cuts. The GLB is read-only.
 *
 *   node tools/analyze-shoulder-reference.mjs reference.glb
 */
import fs from 'node:fs';

const input = process.argv[2] ?? 'reference-materials/female-base-mesh-base_female.glb';
const file = fs.readFileSync(input);
if (file.toString('ascii', 0, 4) !== 'glTF') throw new Error('Not a binary glTF file.');
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
const bin = file.subarray(28 + jsonLength);

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, k) => a.map(v => v * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(...a);
const unit = a => scale(a, 1 / norm(a));
const mix = (a, b, t) => add(a, scale(sub(b, a), t));
const orth = (v, d) => unit(sub(v, scale(d, dot(v, d))));
const round = (v, digits = 4) => +v.toFixed(digits);
const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
};

function read(index) {
  const a = gltf.accessors[index], view = gltf.bufferViews[a.bufferView];
  const size = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4}[a.type];
  const [bytes, method] = {5121: [1, 'getUint8'], 5123: [2, 'getUint16'],
    5125: [4, 'getUint32'], 5126: [4, 'getFloat32']}[a.componentType];
  const data = new DataView(bin.buffer, bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0));
  const stride = view.byteStride ?? size * bytes;
  return Array.from({length: a.count}, (_, i) =>
    Array.from({length: size}, (_, c) => data[method](i * stride + c * bytes, true)));
}

const parent = new Map();
gltf.nodes.forEach((node, i) => (node.children ?? []).forEach(c => parent.set(c, i)));
function scaleBy(p, s) { return p.map((v, i) => v * s[i]); }
function toWorld(i, p) {
  const node = gltf.nodes[i];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const q = scaleBy(p, node.scale ?? [1, 1, 1]);
  const t = scale(cross([x, y, z], q), 2);
  const moved = add(add(add(q, scale(t, w)), cross([x, y, z], t)), node.translation ?? [0, 0, 0]);
  return parent.has(i) ? toWorld(parent.get(i), moved) : moved;
}
const jointIndex = name => gltf.nodes.findIndex(n => n.name === name);
const joint = name => {
  const i = jointIndex(name);
  if (i < 0) throw new Error('Reference has no joint ' + name);
  return toWorld(i, [0, 0, 0]);
};

const skinned = gltf.meshes.flatMap(m => m.primitives).filter(p => p.attributes.JOINTS_0 !== undefined);
const primitive = skinned.sort((a, b) =>
  gltf.accessors[b.attributes.POSITION].count - gltf.accessors[a.attributes.POSITION].count)[0];
if (!primitive) throw new Error('No skinned body primitive found.');
const V = read(primitive.attributes.POSITION);
const indices = read(primitive.indices).map(v => v[0]);
const joints = read(primitive.attributes.JOINTS_0), weights = read(primitive.attributes.WEIGHTS_0);
const names = gltf.skins[0].joints.map(i => gltf.nodes[i].name);
const dominantIndex = joints.map((slots, i) => slots[weights[i].indexOf(Math.max(...weights[i]))]);
const dominant = dominantIndex.map(i => names[i]);
const faces = [];
for (let i = 0; i < indices.length; i += 3) faces.push(indices.slice(i, i + 3));

const floor = Math.min(...V.map(v => v[1]));
const stature = Math.max(...V.map(v => v[1])) - floor;
const [clavicle, acromion, shoulder, elbow] =
  ['clavicle.L', 'shoulder01.L', 'upperarm01.L', 'lowerarm01.L'].map(joint);
const axis = unit(sub(elbow, shoulder));
const front = orth([0, 0, 1], axis);
let out = unit(cross(front, axis));
if (out[0] < 0) out = scale(out, -1);
const upperLength = norm(sub(elbow, shoulder));
const relative = (a, b) => scale(sub(a, b), 1 / stature);
const shoulderJointNames = names.filter(name => /^(clavicle|shoulder|scapula|upperarm)/i.test(name));
const shoulderJointSet = new Set(shoulderJointNames);
const shoulderFaces = faces.filter(face => face.some(i => shoulderJointSet.has(dominant[i])));

function slice(list, origin, normal) {
  const segments = [];
  for (const face of list) {
    const d = face.map(i => dot(sub(V[i], origin), normal));
    const hit = [];
    for (let k = 0; k < 3; k++) {
      const n = (k + 1) % 3;
      if ((d[k] < 0) !== (d[n] < 0)) hit.push(mix(V[face[k]], V[face[n]], d[k] / (d[k] - d[n])));
    }
    if (hit.length === 2) segments.push(hit);
  }
  return segments;
}

const boneStats = shoulderJointNames.map(name => {
  let vertices = 0, totalWeight = 0, dominantVertices = 0;
  const jointSlot = names.indexOf(name);
  for (let i = 0; i < V.length; i++) {
    if (dominant[i] === name) dominantVertices++;
    for (let k = 0; k < 4; k++) {
      if (joints[i][k] === jointSlot) totalWeight += weights[i][k];
    }
    if (dominant[i] === name || joints[i].some((j, k) => j === jointSlot && weights[i][k] > 0.01)) vertices++;
  }
  return {joint: name, weightedVertices: vertices, dominantVertices, weightSum: round(totalWeight, 1)};
});

const sectionStations = [-0.075, -0.060, -0.045, -0.030, -0.015, 0,
  0.015, 0.030, 0.045, 0.060, 0.075, 0.090, 0.120].map(v => v * stature);
const humeralSections = sectionStations.map(s => {
  const origin = add(shoulder, scale(axis, s));
  const points = slice(shoulderFaces, origin, axis).flat()
    .filter(p => norm(sub(p, origin)) < 0.19 * stature)
    .map(p => [dot(sub(p, origin), out) / stature, dot(sub(p, origin), front) / stature]);
  if (!points.length) return {stationH: round(s / stature), points: 0};
  const lateral = points.map(p => p[0]), depth = points.map(p => p[1]);
  return {
    stationH: round(s / stature),
    points: points.length,
    lateralBandH: [round(quantile(lateral, 0.02)), round(quantile(lateral, 0.98))],
    posteriorAnteriorH: [round(quantile(depth, 0.02)), round(quantile(depth, 0.98))]
  };
});

const heightStations = [0.735, 0.750, 0.765, 0.780, 0.795, 0.810, 0.825, 0.840, 0.855, 0.870];
const horizontalSections = heightStations.map(f => {
  const points = slice(faces, [0, floor + f * stature, 0], [0, 1, 0]).flat();
  if (!points.length) return {heightH: f, points: 0};
  const side = points.filter(p => p[0] >= 0);
  const outerBand = side.filter(p => p[0] / stature >= 0.035 && p[0] / stature <= 0.19);
  return {
    heightH: f,
    points: points.length,
    halfWidthH: round(Math.max(...side.map(p => p[0])) / stature),
    shoulderBandFrontH: outerBand.length ? round(Math.max(...outerBand.map(p => p[2])) / stature) : null,
    shoulderBandBackH: outerBand.length ? round(Math.min(...outerBand.map(p => p[2])) / stature) : null
  };
});

const lateralOffsets = [-0.035, -0.020, -0.005, 0.010, 0.025, 0.040, 0.055, 0.075].map(v => v * stature);
const sagittalSections = lateralOffsets.map(dx => {
  const x = acromion[0] + dx;
  const points = slice(faces, [x, 0, 0], [1, 0, 0]).flat()
    .filter(p => (p[1] - floor) / stature >= 0.72 && (p[1] - floor) / stature <= 0.88);
  if (!points.length) return {xFromAcromionH: round(dx / stature), points: 0};
  return {
    xFromAcromionH: round(dx / stature),
    points: points.length,
    heightRangeH: [round((Math.min(...points.map(p => p[1])) - floor) / stature),
      round((Math.max(...points.map(p => p[1])) - floor) / stature)],
    posteriorAnteriorH: [round(Math.min(...points.map(p => p[2])) / stature),
      round(Math.max(...points.map(p => p[2])) / stature)]
  };
});

const distances = {
  clavicleToAcromionH: norm(relative(acromion, clavicle)),
  acromionToHumeralJointH: norm(relative(shoulder, acromion)),
  clavicleToHumeralJointH: norm(relative(shoulder, clavicle)),
  upperArmLengthH: upperLength / stature
};
const landmarks = Object.fromEntries([
  ['clavicle', clavicle], ['acromion', acromion], ['humeralJoint', shoulder], ['elbow', elbow]
].map(([name, point]) => [name, {
  xH: round(point[0] / stature),
  heightH: round((point[1] - floor) / stature),
  frontDepthH: round(point[2] / stature)
}]));
const vectors = {
  clavicleToAcromionH: relative(acromion, clavicle).map(v => round(v)),
  acromionToHumeralJointH: relative(shoulder, acromion).map(v => round(v))
};

console.log(JSON.stringify({
  source: input,
  statureMetres: round(stature, 4),
  coordinateConvention: '+Y up, +Z front, +X left shoulder',
  landmarks,
  distances: Object.fromEntries(Object.entries(distances).map(([k, v]) => [k, round(v)])),
  landmarkVectorsH: vectors,
  shoulderRigJoints: boneStats,
  shoulderWeightedFaceCount: shoulderFaces.length,
  humeralAxisSections: humeralSections,
  horizontalUpperTorsoSections: horizontalSections,
  lateralSagittalSections: sagittalSections
}, null, 2));
