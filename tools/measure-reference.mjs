#!/usr/bin/env node
/**
 * Measure a skinned reference GLB and regenerate the upper-body profile tables.
 * The mesh is only measured; none of its geometry is copied into the project.
 *
 *   node tools/measure-reference.mjs reference.glb [out.js]
 *
 * Expects an A- or T-posed humanoid, +Y up, +Z front, metres, with MakeHuman-style
 * joint names (upperarm01.L, lowerarm01.L, wrist.L, finger1-1.L ...).
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, k) => a.map(v => v * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(...a);
const unit = a => scale(a, 1 / norm(a));
const mix = (a, b, t) => add(a, scale(sub(b, a), t));
const orth = (v, d) => unit(sub(v, scale(d, dot(v, d))));

// --- GLB ---------------------------------------------------------------------
const [input, output = path.join(path.dirname(fileURLToPath(import.meta.url)),
  '../src/fabric/upper-body/profiles.js')] = process.argv.slice(2);
if (!input) throw new Error('Usage: node tools/measure-reference.mjs reference.glb [out.js]');
const file = fs.readFileSync(input);
if (file.toString('ascii', 0, 4) !== 'glTF') throw new Error('Not a binary glTF file.');
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
const bin = file.subarray(28 + jsonLength);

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

// Node world transforms, as [3x3 columns, translation].
const parent = new Map();
gltf.nodes.forEach((node, i) => (node.children ?? []).forEach(c => parent.set(c, i)));
function toWorld(i, p) {
  const node = gltf.nodes[i];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const q = scaleBy(p, node.scale ?? [1, 1, 1]);
  const t = scale(cross([x, y, z], q), 2);
  const moved = add(add(add(q, scale(t, w)), cross([x, y, z], t)), node.translation ?? [0, 0, 0]);
  return parent.has(i) ? toWorld(parent.get(i), moved) : moved;
}
function scaleBy(p, s) { return p.map((v, i) => v * s[i]); }
const joint = name => {
  const i = gltf.nodes.findIndex(n => n.name === name);
  if (i < 0) throw new Error('Reference has no joint ' + name);
  return toWorld(i, [0, 0, 0]);
};

// The body is the primitive with the most vertices.
const skinned = gltf.meshes.flatMap(m => m.primitives).filter(p => p.attributes.JOINTS_0 !== undefined);
const primitive = skinned.sort((a, b) =>
  gltf.accessors[b.attributes.POSITION].count - gltf.accessors[a.attributes.POSITION].count)[0];
const V = read(primitive.attributes.POSITION);
const indices = read(primitive.indices).map(v => v[0]);
const joints = read(primitive.attributes.JOINTS_0), weights = read(primitive.attributes.WEIGHTS_0);
const names = gltf.skins[0].joints.map(i => gltf.nodes[i].name);
const bone = V.map((_, i) => names[joints[i][weights[i].indexOf(Math.max(...weights[i]))]]);
const faces = [];
for (let i = 0; i < indices.length; i += 3) faces.push(indices.slice(i, i + 3));
const select = test => faces.filter(f => test(bone[f[0]]));

const floor = Math.min(...V.map(v => v[1]));
const stature = Math.max(...V.map(v => v[1])) - floor;

/** Segments where triangles cross the plane dot(p - origin, normal) = 0. */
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
/** Farthest crossing of a 2D ray from the origin with the section segments. */
function ray(segments, dx, dy, maximum = Infinity) {
  let best = null;
  for (const [a, b] of segments) {
    const ex = b[0] - a[0], ey = b[1] - a[1], det = ex * dy - ey * dx;
    if (Math.abs(det) < 1e-12) continue;
    const u = (dx * a[1] - dy * a[0]) / det;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    const t = (ex * a[1] - ey * a[0]) / det;
    if (t > 0 && t <= maximum && (best === null || t > best)) best = t;
  }
  return best;
}
/** Monotone-chain convex hull for projected reference cross-sections. */
function convexHull2d(points) {
  const sorted = points.map(p => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const unique = [];
  for (const p of sorted) {
    const last = unique.at(-1);
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-8) unique.push(p);
  }
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of unique) {
    while (lower.length >= 2 && turn(lower.at(-2), lower.at(-1), p) <= 1e-10) lower.pop();
    lower.push(p);
  }
  for (const p of [...unique].reverse()) {
    while (upper.length >= 2 && turn(upper.at(-2), upper.at(-1), p) <= 1e-10) upper.pop();
    upper.push(p);
  }
  return lower.length + upper.length > 2
    ? [...lower.slice(0, -1), ...upper.slice(0, -1)] : unique;
}
const smoothColumns = (rows, passes) => {
  for (let pass = 0; pass < passes; pass++) {
    const old = rows.map(r => [...r]);
    for (let i = 1; i + 1 < rows.length; i++) {
      for (let c = 1; c < rows[i].length; c++) rows[i][c] = (old[i - 1][c] + 2 * old[i][c] + old[i + 1][c]) / 4;
    }
  }
  return rows;
};

// --- Trunk and neck ----------------------------------------------------------
const armBone = name => /^(upperarm|lowerarm|wrist|metacarpal|finger)/.test(name);
const trunkFaces = select(name => !armBone(name));
const ANGLES = 13; // 0 (front) to 180 (back) degrees; coarse on purpose: no fine detail
const heights = [0.58, 0.60, 0.62, 0.64, 0.66, 0.68, 0.70, 0.715, 0.73, 0.745, 0.76,
  0.772, 0.784, 0.796, 0.808, 0.818, 0.828, 0.838, 0.848, 0.860, 0.872];
const trunk = heights.map(f => {
  const segments = slice(trunkFaces, [0, floor + f * stature, 0], [0, 1, 0])
    .map(s => s.map(p => [p[0], p[2]]));
  const depth = segments.flat().filter(p => Math.abs(p[0]) < 0.02).map(p => p[1]);
  const centre = (Math.max(...depth) + Math.min(...depth)) / 2;
  const shifted = segments.map(s => s.map(p => [p[0], p[1] - centre]));
  const radii = Array.from({length: ANGLES}, (_, i) => {
    const a = Math.PI * i / (ANGLES - 1);
    const sides = [1, -1].map(side => ray(shifted, side * Math.sin(a), Math.cos(a))).filter(v => v !== null);
    return sides.length ? sides.reduce((s, v) => s + v, 0) / sides.length : null;
  });
  for (let i = 0; i < ANGLES; i++) {
    if (radii[i] !== null) continue;
    let lo = i - 1, hi = i + 1;
    while (hi < ANGLES && radii[hi] === null) hi++;
    radii[i] = radii[lo] + (radii[hi] - radii[lo]) / (hi - lo);
  }
  return [f, centre / stature, ...radii.map(r => r / stature)];
});
smoothColumns(trunk, 1);

// --- Arm (left side of the reference is +X) ----------------------------------
const [shoulder, elbow, wrist] = ['upperarm01.L', 'lowerarm01.L', 'wrist.L'].map(joint);
const [clavicle, acromion] = ['clavicle.L', 'shoulder01.L'].map(joint);
const mcp = [2, 3, 4, 5].map(k => joint('finger' + k + '-1.L'));
const handAxis = unit(sub(scale(mcp.reduce(add), 0.25), wrist));
const upper = norm(sub(elbow, shoulder)), fore = norm(sub(wrist, elbow));
const proximal = norm(sub(joint('finger3-2.L'), mcp[1]));
const palm = norm(sub(mcp[1], wrist)) + 0.25 * proximal; // to the finger webs
const armFaces = select(name => armBone(name) && name.endsWith('.L') && !name.startsWith('finger'));
const shoulderBone = name => /^(clavicle|shoulder|upperarm)/.test(name) && name.endsWith('.L');
const shoulderSlots = new Set(names.map((name, i) => shoulderBone(name) ? i : -1).filter(i => i >= 0));
const shoulderWeight = joints.map((slots, i) => slots.reduce((sum, jointId, k) =>
  sum + (shoulderSlots.has(jointId) ? weights[i][k] : 0), 0));
// A vertex may belong to the girdle through a blended influence even when
// another bone is its single strongest weight. Keep those transition faces.
const shoulderFaces = faces.filter(face => face.some(i => shoulderWeight[i] >= 0.08));
const broadHand = orth(sub(mcp[0], mcp[3]), handAxis);

/** Point and local frame at arc length s (metres) from the shoulder joint. */
function frameAt(s) {
  let origin, direction;
  if (s <= upper) { direction = unit(sub(elbow, shoulder)); origin = mix(shoulder, elbow, s / upper); }
  else if (s <= upper + fore) { direction = unit(sub(wrist, elbow)); origin = mix(elbow, wrist, (s - upper) / fore); }
  else { direction = handAxis; origin = add(wrist, scale(handAxis, s - upper - fore)); }
  // Width axis turns from anatomical front (upper arm) to the knuckle line (hand).
  const t = Math.max(0, Math.min(1, (s - upper) / fore));
  const front = orth(unit(mix([0, 0, 1], broadHand, t)), direction);
  let out = unit(cross(front, direction));
  if (out[0] < 0) out = scale(out, -1);
  return {origin, direction, front, out};
}

function section(s) {
  const {origin, direction, front, out} = frameAt(s);
  let segments = slice(armFaces, origin, direction).map(seg => seg.map(p => [dot(sub(p, origin), out), dot(sub(p, origin), front)]));
  segments = segments.filter(seg => Math.min(...seg.map(p => Math.hypot(...p))) < 0.09);
  const points = segments.flat();
  if (segments.length < 4 || points.length < 12) return null;
  const range = k => [Math.min(...points.map(p => p[k])), Math.max(...points.map(p => p[k]))];
  const [x0, x1] = range(0), [y0, y1] = range(1);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const centred = segments.map(seg => seg.map(p => [p[0] - cx, p[1] - cy]));
  const a = (x1 - x0) / 2, b = (y1 - y0) / 2;
  if (a < 1e-4 || b < 1e-4) return null;
  // Fit the superellipse exponent around the section centroid, but preserve
  // front and back radii measured from the humeral axis. This retains the
  // reference's anterior shoulder fullness instead of forcing a symmetric tube.
  const diagonal = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([i, j]) => ray(centred, i * a, j * b))
    .filter(v => v !== null && Number.isFinite(v) && v > 0);
  if (diagonal.length < 3) return null;
  const k = diagonal.reduce((m, v) => m + v, 0) / diagonal.length;
  const n = Math.max(2, Math.min(3.5, Math.log(2) / -Math.log(Math.min(0.99, k))));
  const lateral = Math.max(Math.abs(x0), Math.abs(x1));
  const frontRadius = Math.max(y1, 1e-5), backRadius = Math.max(-y0, 1e-5);
  return [lateral, frontRadius, backRadius, n];
}

const wristS = upper + fore, knuckleS = wristS + palm;
// Add proximal humeral sections before the former 20% station. A section is
// retained only when the reference actually supplies a stable, closed arm
// contour there; this avoids inventing a shoulder radius where the arm blends
// into the torso. The generated ARM profile therefore carries the measured
// deltoid-root taper into the loft, just as the leg and foot profiles do.
const stations = [...new Set([
  // Dense samples resolve the deltoid root instead of interpolating across
  // the previous 20%-to-34% upper-arm gap.
  0.02 * upper, 0.04 * upper, 0.06 * upper, 0.08 * upper, 0.10 * upper,
  0.12 * upper, 0.14 * upper, 0.16 * upper, 0.18 * upper, 0.20 * upper,
  0.22 * upper, 0.24 * upper, 0.26 * upper, 0.28 * upper, 0.30 * upper,
  0.32 * upper, 0.34 * upper, 0.52 * upper, 0.72 * upper, 0.90 * upper, upper,
  upper + 0.18 * fore, upper + 0.40 * fore, upper + 0.70 * fore,
  upper + 0.90 * fore, wristS, wristS + 0.30 * palm,
  wristS + 0.60 * palm, knuckleS - 0.04 * palm
].map(value => +value.toFixed(8)))].sort((a, b) => a - b);
const arm = stations.flatMap(s => {
  const measured = section(Math.min(s, wristS + 0.85 * palm));
  return measured ? [[s / stature, measured[0] / stature, measured[1] / stature,
    measured[2] / stature, measured[3]]] : [];
});
if (arm.length < 6) throw new Error('Reference produced too few valid arm sections.');
// The thumb mound is modelled by the thumb itself, so cap the palm breadth.
const breadth = norm(sub(mcp[0], mcp[3])) * 4 / 3 / 2 / stature;
for (const row of arm) if (row[0] > wristS / stature + 1e-9) row[2] = row[3] = Math.min(row[2], breadth);
arm.at(-1)[1] = Math.max(arm.at(-1)[1], 0.0050);
arm.at(-1)[2] = arm.at(-1)[3] = breadth;
arm.at(-1)[0] = knuckleS / stature;
// One light Laplacian pass regularizes section noise while preserving endpoints.
smoothColumns(arm, 1);

// Dense angular contours of the combined shoulder girdle. Each row is a
// section perpendicular to the humeral axis, sampled from the actual GLB
// surface. Angle 0 points laterally, pi/2 anteriorly, pi medially and 3pi/2
// posteriorly. The procedural ring has the same 72 angular samples.
const SHOULDER_ANGLES = 72;
const shoulderStations = [
  ...Array.from({length: 17}, (_, i) => (0.02 + 0.02 * i) * upper),
  0.52 * upper
].map(value => +value.toFixed(8));
const shoulderProfile = shoulderStations.flatMap(s => {
  const {origin, direction, front, out} = frameAt(s);
  const segments = slice(shoulderFaces, origin, direction)
    .map(segment => segment.map(point => [
      dot(sub(point, origin), out) / stature,
      dot(sub(point, origin), front) / stature
    ]))
    .filter(segment => Math.min(...segment.map(point => Math.hypot(...point))) < 0.11);
  const near = segments.flat().filter(point => Math.hypot(...point) < 0.09);
  if (segments.length < 12 || near.length < 24) {
    console.log('SHOULDER_SKIP=' + JSON.stringify({station: +(s / stature).toFixed(5), segments: segments.length, near: near.length}));
    return [];
  }
  // A section can be open where shoulder-girdle faces blend into the torso.
  // Build a local convex envelope, then measure from its area centroid. This
  // gives a stable closed boundary without forcing the centre onto the humerus.
  const hull = convexHull2d(near);
  if (hull.length < 8) return [];
  let twiceArea = 0, centroidX = 0, centroidY = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const cross2 = a[0] * b[1] - b[0] * a[1];
    twiceArea += cross2;
    centroidX += (a[0] + b[0]) * cross2;
    centroidY += (a[1] + b[1]) * cross2;
  }
  if (Math.abs(twiceArea) < 1e-10) return [];
  const centreX = centroidX / (3 * twiceArea), centreY = centroidY / (3 * twiceArea);
  const boundary = hull.map((point, i) => [point, hull[(i + 1) % hull.length]]);
  const radii = Array.from({length: SHOULDER_ANGLES}, (_, i) => {
    const angle = Math.PI * 2 * i / SHOULDER_ANGLES;
    const radius = ray(boundary.map(edge => edge.map(point => [
      point[0] - centreX, point[1] - centreY
    ])), Math.cos(angle), Math.sin(angle), 0.11);
    return radius !== null && Number.isFinite(radius) ? radius : null;
  });
  const valid = radii.reduce((sum, value) => sum + (value !== null ? 1 : 0), 0);
  if (valid < SHOULDER_ANGLES - 8) {
    console.log('SHOULDER_SKIP=' + JSON.stringify({station: +(s / stature).toFixed(5), segments: segments.length, near: near.length, validRays: valid}));
    return [];
  }
  // Fill only small angular gaps. Large holes reject the section rather than
  // silently inventing a contour across disconnected geometry.
  for (let i = 0; i < SHOULDER_ANGLES; i++) {
    if (radii[i] !== null) continue;
    let before = 1, after = 1;
    while (before <= SHOULDER_ANGLES && radii[(i - before + SHOULDER_ANGLES) % SHOULDER_ANGLES] === null) before++;
    while (after <= SHOULDER_ANGLES && radii[(i + after) % SHOULDER_ANGLES] === null) after++;
    if (before + after - 1 > 9) return [];
    const a = radii[(i - before + SHOULDER_ANGLES) % SHOULDER_ANGLES];
    const b = radii[(i + after) % SHOULDER_ANGLES];
    radii[i] = a + (b - a) * before / (before + after);
  }
  if (radii.some(value => !Number.isFinite(value) || value <= 0)) return [];
  console.log('SHOULDER_OK=' + JSON.stringify({station: +(s / stature).toFixed(5), segments: segments.length, near: near.length, validRays: valid, centreX: +centreX.toFixed(5), centreY: +centreY.toFixed(5)}));
  return [[s / stature, centreX, centreY, ...radii.map(value => value)]];
});
if (shoulderProfile.length < 8) {
  throw new Error('Reference produced too few closed combined-shoulder sections (' + shoulderProfile.length + ').');
}
// One axial pass and one circular angular pass suppress triangle-density noise.
smoothColumns(shoulderProfile, 1);
for (let pass = 0; pass < 1; pass++) {
  const previous = shoulderProfile.map(row => [...row]);
  for (let r = 0; r < shoulderProfile.length; r++) {
    for (let a = 3; a < 3 + SHOULDER_ANGLES; a++) {
      const before = 3 + ((a - 4 + SHOULDER_ANGLES) % SHOULDER_ANGLES);
      const after = 3 + ((a - 2) % SHOULDER_ANGLES);
      shoulderProfile[r][a] = (previous[r][before] + 2 * previous[r][a] + previous[r][after]) / 4;
    }
  }
}

// --- Digits ------------------------------------------------------------------
function digit(k) {
  const chain = [1, 2, 3].map(i => joint('finger' + k + '-' + i + '.L'));
  const direction = unit(sub(chain[2], chain[1]));
  const own = select(name => name.startsWith('finger' + k + '-') && name.endsWith('.L'));
  const tip = Math.max(...own.flat().map(i => dot(sub(V[i], chain[2]), direction)));
  const lengths = [norm(sub(chain[1], chain[0])), norm(sub(chain[2], chain[1])), tip];
  const total = lengths[0] + lengths[1] + lengths[2];
  const radiusAt = t => {
    let d = t * total, i = 0;
    while (i < 2 && d > lengths[i]) d -= lengths[i++];
    const a = i < 2 ? sub(chain[i + 1], chain[i]) : direction;
    const origin = add(chain[i], scale(unit(a), d));
    const points = slice(own, origin, unit(a)).flat().map(p => norm(sub(p, origin))).filter(r => r < 0.02);
    return points.reduce((m, r) => m + r, 0) / points.length;
  };
  const profile = [0.2, 0.4, 0.55, 0.72, 0.86].map(radiusAt);
  // Thumb length runs from its first joint; fingers from the web.
  const visible = k === 1 ? total : total - 0.25 * lengths[0];
  return {length: visible / stature, radius: profile[0] / stature, profile: profile.map(r => r / profile[0])};
}
const digits = [1, 2, 3, 4, 5].map(digit);
const [thumb, ...fingers] = digits;
const mean = i => fingers.reduce((m, d) => m + d.profile[i], 0) / fingers.length;

// --- Landmarks ---------------------------------------------------------------
/** Number of closed curves in a horizontal section of the whole mesh. */
function loops(f) {
  const segments = slice(faces, [0, floor + f * stature, 0], [0, 1, 0]);
  const id = p => p.map(v => Math.round(v * 1e5)).join();
  const root = new Map();
  const find = k => { if (!root.has(k)) root.set(k, k); while (root.get(k) !== k) k = root.get(k); return k; };
  for (const [a, b] of segments) root.set(find(id(a)), find(id(b)));
  const size = new Map();
  for (const [a] of segments) size.set(find(id(a)), (size.get(find(id(a))) ?? 0) + 1);
  return [...size.values()].filter(n => n > 8).length;
}
let armpit = 0.78;
while (armpit > 0.68 && loops(armpit) < 3) armpit -= 0.002;
const topSlice = slice(faces, [shoulder[0] - 0.02, 0, 0], [1, 0, 0]).flat();
const shoulderTop = (Math.max(...topSlice.map(p => p[1])) - floor) / stature;

const landmarks = {
  clavicle: (clavicle[1] - floor) / stature,
  clavicleX: clavicle[0] / stature,
  clavicleDepth: clavicle[2] / stature,
  acromion: (acromion[1] - floor) / stature,
  acromionX: acromion[0] / stature,
  acromionDepth: acromion[2] / stature,
  shoulderJoint: (shoulder[1] - floor) / stature,
  shoulderJointX: shoulder[0] / stature,
  shoulderJointDepth: shoulder[2] / stature,
  armpit,
  shoulderTop: shoulderTop - 0.012,
  neckTop: 0.872,
  elbow: upper / stature,
  wrist: wristS / stature,
  knuckle: knuckleS / stature,
  fingertip: (knuckleS / stature) + fingers[1].length
};

// Sample horizontal head contours above the neck-top plane. Convex hulls
// remove open eye/mouth loops; Laplacian passes reduce triangulation noise
// without editing or smoothing the reference GLB itself.
const HEAD_ANGLES = 25;
const headBaseY = floor + landmarks.neckTop * stature;
const headBaseSegments = slice(faces, [0, headBaseY, 0], [0, 1, 0])
  .map(segment => segment.map(point => [point[0], point[2]]));
if (headBaseSegments.length < 12) throw new Error('Reference has no stable neck-top contour.');
const headBaseHull = convexHull2d(headBaseSegments.flat());
const headBaseDepth = (Math.max(...headBaseHull.map(p => p[1]))
  + Math.min(...headBaseHull.map(p => p[1]))) / 2;
const headHeights = Array.from({length: 31}, (_, i) => 0.004 + i * 0.004);
const head = headHeights.map(height => {
  const segments = slice(faces, [0, headBaseY + height * stature, 0], [0, 1, 0])
    .map(segment => segment.map(point => [point[0], point[2]]));
  if (segments.length < 12) throw new Error('Head contour is missing at ' + height.toFixed(3) + ' H.');
  const hull = convexHull2d(segments.flat());
  if (hull.length < 8) throw new Error('Head contour is unstable at ' + height.toFixed(3) + ' H.');
  const centre = (Math.max(...hull.map(p => p[1])) + Math.min(...hull.map(p => p[1]))) / 2;
  const boundary = hull.map((point, i) => [point, hull[(i + 1) % hull.length]]);
  const radii = Array.from({length: HEAD_ANGLES}, (_, i) => {
    const angle = Math.PI * i / (HEAD_ANGLES - 1);
    const hits = [ray(boundary, Math.sin(angle), Math.cos(angle)),
      ray(boundary, -Math.sin(angle), Math.cos(angle))].filter(v => v !== null && Number.isFinite(v));
    return hits.length ? hits.reduce((sum, value) => sum + value, 0) / hits.length : null;
  });
  for (let i = 0; i < radii.length; i++) {
    if (radii[i] !== null) continue;
    let lo = i - 1, hi = i + 1;
    while (lo >= 0 && radii[lo] === null) lo--;
    while (hi < radii.length && radii[hi] === null) hi++;
    if (lo < 0 && hi >= radii.length) throw new Error('Head section has no radial intersections.');
    if (lo < 0) radii[i] = radii[hi];
    else if (hi >= radii.length) radii[i] = radii[lo];
    else radii[i] = radii[lo] + (radii[hi] - radii[lo]) * (i - lo) / (hi - lo);
  }
  return [height, (centre - headBaseDepth) / stature, ...radii.map(radius => radius / stature)];
});
for (let pass = 0; pass < 2; pass++) {
  const previous = head.map(row => [...row]);
  for (let r = 0; r < head.length; r++) {
    for (let c = 3; c + 1 < head[r].length; c++) {
      head[r][c] = previous[r][c]
        + 0.16 * ((previous[r][c - 1] + previous[r][c + 1]) / 2 - previous[r][c]);
    }
  }
}
for (let pass = 0; pass < 2; pass++) {
  const previous = head.map(row => [...row]);
  for (let r = 1; r + 1 < head.length; r++) {
    for (let c = 1; c < head[r].length; c++) {
      head[r][c] = previous[r][c]
        + 0.14 * ((previous[r - 1][c] + previous[r + 1][c]) / 2 - previous[r][c]);
    }
  }
}

const n = v => +v.toFixed(5);
const table = rows => rows.map(r => '  [' + r.map(n).join(', ') + ']').join(',\n');
fs.writeFileSync(output, `/**
 * Upper-body profile tables. GENERATED by tools/measure-reference.mjs.
 *
 * Source: ${path.basename(input)}
 * ${gltf.asset.copyright ?? 'No licence statement in the file.'}
 * Reference stature: ${stature.toFixed(3)} m.
 *
 * Units: every length is a FRACTION OF STATURE (H). f is height above the floor,
 * s is distance along the arm from the shoulder joint.
 */
export const LANDMARKS = Object.freeze({
${Object.entries(landmarks).map(([k, v]) => '  ' + k + ': ' + n(v)).join(',\n')}
});

// [f, centreDepth, radius at 0, 15, ... 180 degrees from front]
export const TRUNK = Object.freeze([
${table(trunk)}
]);

// [s, halfThickness, frontHalf, backHalf, superellipseExponent]
export const ARM = Object.freeze([
${table(arm)}
]);

// [s, centre-lateral, centre-anterior, 72 radial samples at 5-degree increments]
// Angle 0 is lateral, 90 anterior, 180 medial, 270 posterior.
export const SHOULDER = Object.freeze([
${table(shoulderProfile)}
]);

// Radial (thumb side) to ulnar. Length from the web row.
export const FINGERS = Object.freeze([
${['index', 'middle', 'ring', 'little'].map((name, i) =>
  `  {name: '${name}', length: ${n(fingers[i].length)}, radius: ${n(fingers[i].radius)}}`).join(',\n')}
]);
export const THUMB = Object.freeze({length: ${n(thumb.length)}, radius: ${n(thumb.radius)}});

// [fraction of digit length, radius multiplier]
export const DIGIT = Object.freeze([
  [0, 1.05], [0.2, 1], [0.4, ${n(mean(1))}], [0.55, ${n(mean(2))}], [0.72, ${n(mean(3))}], [0.86, ${n(mean(4))}], [1, ${n(mean(4) * 0.95)}]
]);
// [height above neck base, +Y centreline offset, 25 radii from front to back at 7.5° steps]
export const HEAD = Object.freeze([
${table(head)}
]);
`);
console.log('Wrote ' + output);
console.log('Proximal shoulder/upper-arm samples (fraction of stature): '
  + JSON.stringify(arm.filter(row => row[0] <= 0.20 * upper / stature + 1e-8)
    .map(row => row.map(n))));
console.log('Combined shoulder angular profile: ' + shoulderProfile.length + ' stations x ' + SHOULDER_ANGLES + ' angles');
console.log('SHOULDER=' + JSON.stringify(shoulderProfile.map(row => row.map(n))));
console.log(JSON.stringify(Object.fromEntries(Object.entries(landmarks).map(([k, v]) => [k, n(v)]))));
