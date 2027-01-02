/**
 * Posing with layered tissue: bones (dual quaternion blend), muscle bulge,
 * skin relaxation (delta mush). Secondary
 * motion belongs to the soft skin, fed through `motion`. Studio axes: Z up, +Y front.
 * The source meshes are never written; posed copies are shown instead.
 */
import {createUpperBodyGeometry} from './upper-body/upper-body.js';
import {createShoulderGirdle} from './upper-body/shoulder-girdle.js';
import {createSkeleton, createSkeletonOverlay} from './skeleton.js';
import {createMuscles, createHingeSwell, createMuscleOverlay} from './muscles.js';
import {createFollowers} from './follow.js';
import {createGpuPose} from './gpu-pose.js';
import {createGpuBend} from './gpu-bend.js';
import {GAIT_REFERENCE} from './gait-reference.js';
import {createNearestVertexIndex} from './spatial-index.js';
import {createContact} from './contact.js';

// Functional ranges are based on published upper-limb ADL task requirements,
 // not presented as universal clinical ROM limits.
const PARTS = [['Shoulder', 'shoulder', 0, 90], ['ShoulderSwing', 'shoulder swing', -40, 90],
  ['ShoulderReach', 'inward reach / plane angle', -65, 105],
  ['ShoulderRotation', 'external/internal rotation', -55, 79],
  ['Elbow', 'elbow', 0, 130], ['Hip', 'hip', -25, 80],
  ['HipSide', 'leg out to side', -5, 45],
  ['Knee', 'knee', 0, 120], ['Ankle', 'ankle', -30, 30]];
export const JOINTS = ['left', 'right'].flatMap(side => PARTS.map(([Part, label, min, max]) =>
  ({name: side + Part, label: (side === 'left' ? 'Left ' : 'Right ') + label, min, max})))
  .concat([['bob', 'Pelvis bob', -12, 12], ['turn', 'Pelvis turn', -12, 12], ['tilt', 'Pelvis tilt', -10, 10]]
    .map(([name, label, min, max]) => ({name, label, min, max})))
  .concat([{name: 'headPitch', label: 'Head pitch', min: -15, max: 15},
    // Height of the soles above the floor, in hundredths of a scene unit.
    {name: 'lift', label: 'Jump height', min: 0, max: 60},
    // Forward bend of the whole upper body at the hips; the legs stay upright.
    {name: 'lean', label: 'Bend forward', min: -20, max: 90},
    // Curves the back on top of the hip bend: half at the waist, half at the chest.
    {name: 'spine', label: 'Curve spine', min: -20, max: 60},
    // Tips the whole body about the hips: positive on its back, negative face down.
    {name: 'recline', label: 'Lie back / face down', min: -90, max: 90}]);
const wave01 = t => 0.5 - 0.5 * Math.cos(t);
const sampleGaitCycle = (curve, phase) => {
  const x = phase * (curve.length - 1), i = Math.floor(x), f = x - i;
  return curve[i] * (1 - f) + curve[Math.min(i + 1, curve.length - 1)] * f;
};
// How far tissue squashes under the body's weight, in scene units (about 4.5 per
// metre): bone, the softest flesh on top of that, and the breast on top again.
const GIVE_FIRM = 0.012, GIVE_FLESH = 0.09, GIVE_BREAST = 0.12;
// Limb of each bone for self-contact: lower and upper trunk, then upper arm,
// forearm, thigh and shin with foot, left and right.
const SEGMENT = [0, 2, 3, 4, 5, 5, 6, 7, 8, 9, 9, 0, 1, 1];
const HAND_DIGITS = ['index', 'middle', 'ring', 'little', 'thumb'];
const handChain = digit => digit === 'thumb'
  ? [['CMC', 'mcp'], ['MCP', 'pip'], ['IP', 'dip'], ['Tip', 'tip']]
  : [['MCP', 'mcp'], ['PIP', 'pip'], ['DIP', 'dip'], ['Tip', 'tip']];
// A hop: dip, push off, fly, absorb the landing, stand. Times in seconds.
const DIP = 0.34, PUSH = 0.16, AIR = 0.28, LAND = 0.16, RISE = 0.45;
const AIR_HEIGHT = 9.81 * 4.5 * AIR * AIR / 8;   // free fall, 4.5 units per metre
const CROUCH = 58;                               // knee angle at the deepest point
const ease = t => t * t * (3 - 2 * t);

function hop(t) {
  let knee = 0, arms = 0, lift = 0, point = 0;
  if (t < DIP) {
    const u = ease(t / DIP);
    knee = CROUCH * u; arms = -25 * u;
  } else if ((t -= DIP) < PUSH) {
    const u = t / PUSH;
    // Height drops with the square of the knee angle: this pushes off at full speed.
    knee = CROUCH * Math.sqrt(1 - u * u); arms = -25 + 55 * u * u;
  } else if ((t -= PUSH) < AIR) {
    const u = t / AIR;
    lift = 4 * AIR_HEIGHT * u * (1 - u);
    point = Math.sin(Math.PI * u);
    arms = 30 - 12 * ease(u);
  } else if ((t -= AIR) < LAND) {
    const u = t / LAND;
    knee = CROUCH * Math.sqrt(u * (2 - u)); arms = 18 - 18 * ease(u);
  } else if ((t -= LAND) < RISE) {
    knee = CROUCH * (1 - ease(t / RISE));
  }
  // Hip and ankle share the knee bend, which keeps the sole flat on the floor.
  const pose = {lift: lift * 100};
  for (const side of ['left', 'right']) {
    pose[side + 'Knee'] = knee;
    pose[side + 'Hip'] = knee / 2;
    pose[side + 'Ankle'] = knee / 2 - 22 * point;
    pose[side + 'ShoulderSwing'] = arms;
    pose[side + 'Elbow'] = 12 * Math.min(1, knee / CROUCH + point);
  }
  return pose;
}
hop.duration = DIP + PUSH + AIR + LAND + RISE;

/** Go into a pose, hold it, and come back. Times in seconds. */
function held(down, hold, up, target) {
  const motion = t => {
    const share = t < down ? ease(t / down)
      : t < down + hold ? 1 : 1 - ease(Math.min(1, (t - down - hold) / up));
    const pose = {};
    for (const [name, value] of Object.entries(target)) {
      for (const key of name[0] === '*' ? ['left' + name.slice(1), 'right' + name.slice(1)] : [name]) {
        pose[key] = value * share;
      }
    }
    return pose;
  };
  motion.duration = down + hold + up;
  return motion;
}

export const MOTIONS = {
  hop,
  // A relaxed bow: mostly from the hips, with a soft curve in the back.
  bow: held(0.8, 1.2, 0.9, {lean: 28, spine: 30, headPitch: -6, '*ShoulderSwing': 38}),
  bendOver: held(1.2, 2, 1.2, {lean: 52, spine: 52, headPitch: -8, '*ShoulderSwing': 90, '*Knee': 8, '*Ankle': 8}),
  squat: held(1, 1.5, 0.9, {lean: 15, '*Hip': 70, '*Knee': 100, '*Ankle': 30, '*ShoulderSwing': 70}),
  lieBack: held(1.8, 3, 1.8, {recline: 90, '*Shoulder': 8}),
  // Face down the feet point, or the toes would hold the body off the floor.
  lieFront: held(1.8, 3, 1.8, {recline: -90, '*Shoulder': 8, '*Ankle': -30}),
  walk(t) {
    if (!GAIT_REFERENCE.available) {
      // Temporary preview fallback until the published curves have been generated.
      const pose = {turn: 0, tilt: 0};
      for (const [side, offset] of [['left', 0], ['right', Math.PI]]) {
        const a = t * 4 + offset;
        pose[side + 'Hip'] = 25 * Math.sin(a);
        pose[side + 'Knee'] = 5 + 50 * Math.max(0, Math.cos(a)) ** 2;
        pose[side + 'Ankle'] = 8 * Math.sin(a + 1);
        pose[side + 'ShoulderSwing'] = -18 * Math.sin(a);
        pose[side + 'Elbow'] = 15 + 10 * wave01(a + Math.PI);
      }
      pose.headPitch = 0;
      return pose;
    }
    const phase = ((t / GAIT_REFERENCE.strideSeconds) % 1 + 1) % 1;
    const {samples} = GAIT_REFERENCE;
    const pose = {turn: 0, tilt: 0};
    for (const side of ['left', 'right']) {
      pose[side + 'Hip'] = sampleGaitCycle(samples[side + 'Hip'], phase);
      pose[side + 'Knee'] = sampleGaitCycle(samples[side + 'Knee'], phase);
      pose[side + 'Ankle'] = sampleGaitCycle(samples[side + 'Ankle'], phase);
      pose[side + 'ShoulderSwing'] = sampleGaitCycle(samples[side + 'ShoulderSwing'], phase);
      pose[side + 'Elbow'] = sampleGaitCycle(samples[side + 'Elbow'], phase);
    }
    pose.headPitch = sampleGaitCycle(samples.headPitch, phase);
    return pose;
  },
  wave: t => ({rightShoulder: 85 * Math.min(1, t * 1.5), rightElbow: 45 + 35 * Math.sin(t * 6)})
};

// Arm angles (from vertical) at which the generator authors a shoulder shape.
const KEYS = [12, 42, 72, 102], ITERATIONS = 4;
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const bump = (v, c, h) => Math.max(0, 1 - ((v - c) / h) ** 2) ** 2;

export function createJoints({THREE, bodyGroup, meshes: sources, garments = [], hands = [], handRig = null, head = null}) {
  const profileStartedAt = performance.now();
  const profilePhases = [];
  let profilePhaseStartedAt = profileStartedAt;
  const markProfilePhase = name => {
    const now = performance.now();
    profilePhases.push({name, durationMs: Number((now - profilePhaseStartedAt).toFixed(1))});
    profilePhaseStartedAt = now;
  };
  const V = (...a) => new THREE.Vector3(...a);
  bodyGroup.updateWorldMatrix(true, true);
  const upperMesh = sources.find(m => m.geometry.userData.bodySurface?.kind === 'upper-body');
  const info = upperMesh?.geometry.userData.bodySurface;
  const shoulderGirdle = info?.landmarks ? createShoulderGirdle({
    THREE, stature: info.stature ?? 7.68, floorZ: info.floorZ ?? -4.54,
    landmarks: info.landmarks
  }) : null;
  const skeleton = createSkeleton({THREE, meshes: sources, stature: info?.stature ?? 7.68,
    floorZ: info?.floorZ ?? -4.54, landmarks: info?.landmarks, shoulderGirdle});
  const handRefs = hands.map(entry => {
    const hand = entry.group ?? entry;
    const side = entry.side ?? hand.userData?.side
      ?? (hand.name?.toLowerCase().includes('left') ? 'left'
        : hand.name?.toLowerCase().includes('right') ? 'right' : null);
    return {side, hand};
  }).filter(({side}) => side === 'left' || side === 'right');
  if (handRig?.jointPositions) {
    // Replace the old single fingertip marker with the true five-digit chains.
    delete skeleton.leftFingertip;
    delete skeleton.rightFingertip;
    const initial = handRig.jointPositions();
    for (const {side, hand} of handRefs) {
      const digits = initial[side];
      if (!digits) continue;
      for (const digit of HAND_DIGITS) {
        const cap = digit[0].toUpperCase() + digit.slice(1), points = digits[digit];
        if (!points) continue;
        let parent = side + 'Wrist';
        const radii = [0.017, 0.014, 0.012, 0.011];
        handChain(digit).forEach(([suffix, key], index) => {
          const name = side + cap + suffix;
          skeleton[name] = {
            parent, position: points[key].clone().applyMatrix4(hand.matrix), radius: radii[index]
          };
          parent = name;
        });
      }
    }
  }
  const overlay = createSkeletonOverlay(THREE, skeleton);
  bodyGroup.add(overlay);
  const limbs = [-1, 1].map(side => {
    const l = {side, key: side < 0 ? 'left' : 'right', H: info?.stature ?? 7.68};
    for (const part of ['Hip', 'Knee', 'Ankle', 'Shoulder', 'Elbow']) {
      l[part.toLowerCase()] = skeleton[l.key + part]?.position;
    }
    if (info) l.axis = l.elbow.clone().sub(l.shoulder).normalize();
    return l;
  });

  // Weld coincident vertices so every seam shares weights, smoothing and normals.
  const ids = new Map(), rest = [], arm = [];
  const parts = sources.map(source => {
    const p = source.geometry.getAttribute('position');
    const weld = new Uint32Array(p.count), original = Float32Array.from({length: p.count * 3},
      (_, i) => p.getComponent(i / 3 | 0, i % 3));
    for (let i = 0; i < p.count; i++) {
      const c = [p.getX(i), p.getY(i), p.getZ(i)];
      const key = c.map(v => Math.round(v * 2000)).join();
      if (!ids.has(key)) { ids.set(key, rest.length); rest.push(V(...c)); arm.push(false); }
      weld[i] = ids.get(key);
      if (source === upperMesh && i >= info.armStart) arm[weld[i]] = true;
    }
    const geometry = source.geometry.clone();
    const mesh = new THREE.Mesh(geometry, source.material);
    mesh.name = source.name + ' (posed)';
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.visible = false;
    mesh.frustumCulled = false;
    bodyGroup.add(mesh);
    const index = geometry.index?.array ?? Uint32Array.from({length: p.count}, (_, i) => i);
    return {source, mesh, geometry, weld, original, index};
  });
  markProfilePhase('skeleton and mesh welding');
  const n = rest.length;
  const armWeld = new Set([...arm.keys()].filter(i => arm[i]));
  const near = Array.from({length: n}, () => new Set());
  for (const {weld, index} of parts) {
    for (let i = 0; i < index.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const a = weld[index[i + k]], b = weld[index[i + (k + 1) % 3]];
        if (a !== b) { near[a].add(b); near[b].add(a); }
      }
    }
  }
  const adjacency = near.map(set => Uint32Array.from(set));
  const diffuse = (values, times, pin) => {
    for (let t = 0; t < times; t++) {
      values = values.map((v, i) => pin?.(i) ?? (adjacency[i].length
        ? (v + adjacency[i].reduce((s, j) => s + values[j], 0) / adjacency[i].length) / 2 : v));
    }
    return values;
  };

  markProfilePhase('welded adjacency graph');

  // Arm weight spreads over the surface from the arm into the shoulder.
  const shoulderOf = i => limbs[rest[i].x < 0 ? 0 : 1];
  // Shoulders are not bent by bones: the generator builds each raised shape
  // with the same vertex layout, and the pose blends between them.
  const upperWeld = parts.find(p => p.source === upperMesh)?.weld;
  const shapes = new Map();
  const shape = angle => {
    if (!shapes.has(angle)) {
      const g = createUpperBodyGeometry({THREE, stature: info.stature, floorZ: info.floorZ,
        seam: info.seam, abductionDegrees: angle});
      shapes.set(angle, g.getAttribute('position').array);
      g.dispose();
    }
    return shapes.get(angle);
  };
  // The shapes only fit if the generator reproduces the mesh on screen.
  const report = {upperVertices: upperWeld?.length ?? 0, generatedVertices: 0, armMismatch: null, raisedMotion: 0};
  if (upperWeld) {
    const base = shape(KEYS[0]), raised = shape(KEYS[2]);
    report.generatedVertices = base.length / 3;
    if (report.generatedVertices === report.upperVertices) {
      report.armMismatch = 0;
      upperWeld.forEach((o, i) => {
        if (!arm[o]) return;
        report.armMismatch = Math.max(report.armMismatch,
          Math.hypot(base[i * 3] - rest[o].x, base[i * 3 + 2] - rest[o].z));
        report.raisedMotion = Math.max(report.raisedMotion, Math.abs(raised[i * 3 + 2] - base[i * 3 + 2]));
      });
    }
  }
  const useShapes = report.armMismatch !== null && report.armMismatch < 0.05 && report.raisedMotion > 0.3;
  report.mode = useShapes ? 'shapes' : 'bones';
  if (upperWeld && !useShapes) console.warn('Raised shoulder shapes do not fit this mesh; rotating the arm instead.', report);
  markProfilePhase('shoulder shape validation and arm falloff');
  const morph = out => {
    if (!useShapes) return;
    const base = shape(KEYS[0]), done = new Set();
    for (const l of limbs) {
      const raise = pose[l.key + 'Shoulder'];
      if (!raise) continue;
      const angle = KEYS[0] + raise;
      const k = Math.max(1, KEYS.findIndex(key => key >= angle));
      const low = shape(KEYS[k - 1]), high = shape(KEYS[k]);
      const f = (angle - KEYS[k - 1]) / (KEYS[k] - KEYS[k - 1]);
      done.clear();
      for (let i = 0; i < upperWeld.length; i++) {
        const o = upperWeld[i];
        const share = smooth(-0.04 * l.H, 0.04 * l.H, l.side * rest[o].x);
        if (!share || done.has(o)) continue;
        done.add(o);
        for (let c = 0; c < 3; c++) {
          const j = i * 3 + c;
          out[o * 3 + c] += share * (low[j] + f * (high[j] - low[j]) - base[j]);
        }
      }
    }
  };

  // The upper arm fades in from the shoulder so swinging does not step at the armpit.
  const fade = !info ? new Array(n).fill(0) : diffuse(rest.map((p, i) => {
    if (!arm[i]) return 0;
    const l = shoulderOf(i);
    return smooth(-0.02 * l.H, 0.1 * l.H, p.clone().sub(l.shoulder).dot(l.axis));
  }), 12);

  // Bones: 0 is the base of the trunk, then upper, fore, thigh, shin, foot per
  // side, the pelvis, and the lumbar and chest parts of the back.
  const skin = rest.map((p, i) => {
    const w = new Map();
    const add = (bone, v) => v > 1e-4 && w.set(bone, (w.get(bone) ?? 0) + v);
    const a = arm[i] ? 1 : 0;
    if (a) {
      const l = shoulderOf(i);
      const s = p.clone().sub(l.shoulder).dot(l.axis);
      const fore = smooth(0.1 * l.H, 0.19 * l.H, s);
      add(rest[i].x < 0 ? 1 : 6, Math.max(0, fade[i] - fore));
      add(rest[i].x < 0 ? 2 : 7, fore);
    }
    const {hip, knee, ankle} = limbs[1];
    const leg = (1 - a) * smooth(hip.z + 0.3, hip.z - 0.55, p.z);
    const width = 0.18 - 0.15 * smooth(hip.z - 0.1, hip.z - 0.45, p.z);
    const right = smooth(-width, width, p.x);
    const shin = smooth(knee.z + 0.25, knee.z - 0.25, p.z);
    const foot = smooth(ankle.z + 0.14, ankle.z - 0.1, p.z);
    for (const [base, share] of [[1, 1 - right], [6, right]]) {
      add(base + 2, leg * share * (1 - shin));
      add(base + 3, leg * share * shin * (1 - foot));
      add(base + 4, leg * share * shin * foot);
    }
    // What is left is trunk: the lower part follows the pelvis, the upper part only its bob.
    const trunk = 1 - [...w.values()].reduce((s, v) => s + v, 0);
    const low = smooth(hip.z + 1.5, hip.z + 0.2, p.z);
    // The back curves gradually, over broad bands around its two pivots.
    const height = info ? (p.z - info.floorZ) / info.stature : 0;
    const lumbar = smooth(0.56, 0.68, height), thorax = smooth(0.66, 0.8, height);
    add(11, trunk * low * (1 - lumbar));
    add(0, trunk * (1 - low) * (1 - lumbar));
    add(12, trunk * (lumbar - thorax));
    add(13, trunk * thorax);
    return [...w];
  });
  markProfilePhase('per-vertex skin weights');

  // Up to four bone slots per vertex, flat so the frame loop allocates nothing.
  const boneIds = new Uint8Array(n * 4), weights = new Float32Array(n * 4);
  skin.forEach((list, i) => [...list].sort((a, b) => b[1] - a[1]).slice(0, 4).forEach(([bone, weight], k) => {
    boneIds[i * 4 + k] = bone; weights[i * 4 + k] = weight;
  }));

  // Relax only around blended joints; elsewhere the surface stays rigid.
  const mixed = skin.map(w => {
    const isTrunk = bone => bone === 0 || bone >= 11;
    const trunk = w.reduce((s, [bone, v]) => isTrunk(bone) ? s + v : s, 0);
    const largest = Math.max(trunk, ...w.map(([bone, v]) => isTrunk(bone) ? 0 : v));
    return Math.min(1, (1 - largest) * 4);
  });
  const mask = diffuse(mixed, 8).map(v => Math.min(1, v * 2));
  const region = [...mask.keys()].filter(i => mask[i] > 0.01);
  const flat = list => Float32Array.from(list.flatMap(v => [v.x, v.y, v.z]));
  const restFlat = flat(rest);
  const scratch = new Float32Array(n * 3);
  // Flat neighbour lists: this loop dominates the frame.
  const start = new Uint32Array(region.length + 1);
  region.forEach((i, r) => { start[r + 1] = start[r] + adjacency[i].length; });
  const links = new Uint32Array(start[region.length]);
  region.forEach((i, r) => links.set(adjacency[i].map(j => j * 3), start[r]));
  const offsets = Uint32Array.from(region, i => i * 3);
  const relax = buffer => {
    scratch.set(buffer);
    let from = buffer, to = scratch;
    for (let pass = 0; pass < ITERATIONS; pass++) {
      for (let r = 0; r < offsets.length; r++) {
        const first = start[r], last = start[r + 1], o = offsets[r];
        if (first === last) continue;
        let x = 0, y = 0, z = 0;
        for (let j = first; j < last; j++) { const l = links[j]; x += from[l]; y += from[l + 1]; z += from[l + 2]; }
        const f = 1 / (last - first);
        to[o] = x * f; to[o + 1] = y * f; to[o + 2] = z * f;
      }
      [from, to] = [to, from];
    }
    return from === buffer ? buffer : (buffer.set(from), buffer);
  };
  const detail = relax(restFlat.slice()).map((v, i) => restFlat[i] - v);
  markProfilePhase('relaxation mask and rest-space detail');

  // Breast tissue: centred on the most forward point of each side of the chest.
  const chest = [], bust = [];
  if (info) {
    const H = info.stature;
    for (const side of [-1, 1]) {
      let apex = null;
      rest.forEach((p, i) => {
        const height = (p.z - info.floorZ) / H, out = p.x * side / H;
        if (arm[i] || height < 0.68 || height > 0.76 || out < 0.025 || out > 0.085) return;
        if (!apex || p.y > apex.y) apex = p;
      });
      if (!apex) continue;
      bust.push(apex.toArray());
      rest.forEach((p, i) => {
        if (arm[i] || p.x * side <= 0) return;
        const weight = bump(p.distanceTo(apex), 0, 0.065 * H) * smooth(apex.y - 0.06 * H, apex.y - 0.025 * H, p.y);
        if (weight < 0.01) return;
        chest.push([i, side < 0 ? 'left' : 'right', weight]);
      });
    }
  }
  report.bust = bust;
  markProfilePhase('chest tissue influence maps');

  const restNormal = (() => {
    const out = rest.map(() => V()), a = V(), b = V();
    for (const {weld, index} of parts) {
      for (let i = 0; i < index.length; i += 3) {
        const [x, y, z] = [0, 1, 2].map(k => weld[index[i + k]]);
        const face = a.subVectors(rest[y], rest[x]).cross(b.subVectors(rest[z], rest[x])).clone();
        out[x].add(face); out[y].add(face); out[z].add(face);
      }
    }
    return out.map(v => v.normalize());
  })();
  markProfilePhase('rest normals');

  // Couple the anatomical clavicle and scapula motion to the torso skin. The
  // patches are authored from the same landmarks used by the skeleton overlay,
  // so there is no second, independently-tuned shoulder motion model.
  const girdlePatches = [];
  if (shoulderGirdle && upperWeld && info) {
    const torsoVertices = [...new Set(Array.from(upperWeld.slice(0, info.armStart)))];
    const definitions = [
      {surface: 'anterior', gain: 0.24, anchors: [
        ['ClavicleMid', 0.056, 0.032],
        ['Acromioclavicular', 0.050, 0.036],
        ['Coracoid', 0.044, 0.040]
      ]},
      {surface: 'posterior', gain: 0.27, anchors: [
        ['ScapularSpine', 0.052, 0.038],
        ['MedialBorder', 0.050, 0.054],
        ['InferiorAngle', 0.047, 0.060]
      ]}
    ];
    for (const side of ['left', 'right']) {
      const sign = side === 'left' ? -1 : 1;
      const restLandmarks = shoulderGirdle.pose(side, 0);
      for (const definition of definitions) {
        const entries = [];
        for (const i of torsoVertices) {
          const point = rest[i], lateral = sign * point.x / (info.stature ?? 7.68);
          if (lateral < 0.005 || lateral > 0.17) continue;
          const H = info.stature ?? 7.68;
          const height = (point.z - (info.floorZ ?? -4.54)) / H;
          const facing = definition.surface === 'anterior'
            ? smooth(0.025, 0.58, restNormal[i].y)
            : smooth(0.025, 0.58, -restNormal[i].y);
          if (facing < 0.005) continue;
          const sideFade = smooth(0.006, 0.026, lateral)
            * (1 - smooth(0.135, 0.17, lateral));
          const seamFade = smooth(info.seamHeightH, info.seamHeightH + 0.052, height);
          const jointDistance = Math.hypot(point.x - restLandmarks.Shoulder.x,
            point.z - restLandmarks.Shoulder.z) / H;
          const attachmentFade = smooth(0.012, 0.060, jointDistance);
          const weights = definition.anchors.map(([name, widthX, widthZ]) => {
            const anchor = restLandmarks[name];
            const dx = (point.x - anchor.x) / (widthX * H);
            const dz = (point.z - anchor.z) / (widthZ * H);
            return Math.exp(-0.5 * (dx * dx + dz * dz));
          });
          const total = weights.reduce((sum, weight) => sum + weight, 0);
          if (total < 1e-5) continue;
          const coverage = smooth(0.04, 0.92, total);
          const mask = facing * sideFade * seamFade * attachmentFade
            * coverage * definition.gain;
          if (mask > 1e-5) {
            entries.push({i, weights, total, mask});
          }
        }
        if (entries.length) {
          girdlePatches.push({
            side, surface: definition.surface,
            anchors: definition.anchors.map(([name]) => name),
            restLandmarks, entries
          });
        }
      }
    }
  }

  const applyShoulderGirdleSkin = out => {
    if (!girdlePatches.length) return;
    const maximum = 0.022 * (info?.stature ?? 7.68);
    for (const patch of girdlePatches) {
      const posed = shoulderGirdle.pose(patch.side, pose[patch.side + 'Shoulder'],
        pose[patch.side + 'ShoulderRotation']);
      const deltas = patch.anchors.map(name =>
        posed[name].clone().sub(patch.restLandmarks[name]));
      for (const {i, weights: localWeights, total, mask} of patch.entries) {
        const delta = V();
        for (let k = 0; k < deltas.length; k++) {
          delta.addScaledVector(deltas[k], localWeights[k] / total);
        }
        const magnitude = delta.length();
        if (magnitude < 1e-8) continue;
        delta.multiplyScalar(mask * Math.min(1, maximum / magnitude));
        const offset = i * 3;
        out[offset] += delta.x;
        out[offset + 1] += delta.y;
        out[offset + 2] += delta.z;
      }
    }
  };

  report.shoulderGirdleSkin = shoulderGirdle ? {
    mode: 'landmark-coupled',
    anteriorVertices: girdlePatches.filter(patch => patch.surface === 'anterior')
      .reduce((sum, patch) => sum + patch.entries.length, 0),
    posteriorVertices: girdlePatches.filter(patch => patch.surface === 'posterior')
      .reduce((sum, patch) => sum + patch.entries.length, 0)
  } : null;

  markProfilePhase('shoulder girdle influence maps');
  const swell = createHingeSwell({rest, normals: restNormal, limbs,
    // Share of the vertex that belongs to the bone carrying each muscle.
    shareOf: (i, bone, l) => {
      const base = l.side < 0 ? 1 : 6;
      const share = offset => skin[i].find(e => e[0] === base + offset)?.[1];
      if (bone === 'shin') return share(3);
      return arm[i] && rest[i].x * l.side > 0 ? 1 - (share(1) ?? 0) : 0;
    }});

  const muscles = createMuscles({THREE, skeleton, stature: info?.stature ?? 7.68,
    rest, normals: restNormal, allowed: i => !arm[i]});
  report.build = muscles.build;
  report.shoulderGirdle = shoulderGirdle ? shoulderGirdle.angles(90) : null;
  const muscleOverlay = createMuscleOverlay(THREE, muscles);
  overlay.add(muscleOverlay);
  const muscleBone = (part, side) => bones[part === 'pelvis' ? 11 : (side < 0 ? 1 : 6) + (part === 'thigh' ? 2 : 3)];
  markProfilePhase('muscle and hinge influence maps');

  // The inner-thigh bridge only joins two legs. Its edge points are the legs' own
  // edge points, so they keep the legs' motion; averaging them with neighbours
  // pulled the edge into the thighs. The points between follow those edges.
  const tied = [];
  const idsOf = test => new Set(parts.filter(p => test(p.source.name)).flatMap(p => [...p.weld]));
  const bridge = idsOf(name => name.includes('inner-thigh bridge'));
  if (bridge.size) {
    const sides = ['left', 'right'].map(key => [...idsOf(name => name.includes(key + ' parametric skin'))]
      .filter(i => bridge.has(i)));
    const edge = new Set(sides.flat());
    const nearestEdge = sides.map(ids => ids.length ? createNearestVertexIndex(restFlat, ids) : null);
    if (sides.every(ids => ids.length)) {
      for (const i of bridge) {
        if (edge.has(i)) continue;
        const point = rest[i];
        const links = nearestEdge.flatMap(index => index.nearest(point.x, point.y, point.z, 4));
        const weights = links.map(({distanceSquared}) => 1 / (distanceSquared + 1e-6));
        const total = weights.reduce((a, b) => a + b, 0);
        tied.push([i, links.map(({index}) => index * 3), weights.map(w => w / total)]);
      }
    }
    report.bridge = {
      bridgeVertices: bridge.size,
      leftCandidates: sides[0].length,
      rightCandidates: sides[1].length,
      indexed: nearestEdge.every((index, side) => !sides[side].length || index?.size === sides[side].length)
    };
  } else {
    report.bridge = {bridgeVertices: 0, leftCandidates: 0, rightCandidates: 0, indexed: true};
  }
  const isTied = new Set(tied.map(([i]) => i));
  report.tied = tied.length;
  markProfilePhase('bridge nearest-neighbor attachment mapping');

  // The hands are separate meshes. Each one is carried as a solid piece by the end
  // of its forearm, so it follows bones and raised shoulder shapes alike, and its
  // finger rig keeps working on the same mesh.
  const basis = (a, b) => {
    const x = a.normalize(), y = b.addScaledVector(x, -b.dot(x)).normalize();
    return new THREE.Matrix4().makeBasis(x, y, V().crossVectors(x, y));
  };
  const carried = handRefs.map(({side, hand}) => {
    const matrix = hand.matrix.clone();
    const wrist = V(0, 0.42, 0).applyMatrix4(matrix); // the hand's wrist cut
    // Keep each hand's carry frame on its own anatomical arm. A global nearest
    // search can pick vertices from the opposite arm when the pose crosses the
    // midline, which makes the hand frame jump sides during inward reach.
    const sideSign = side === 'left' ? -1 : 1;
    const sideArm = [...armWeld].filter(i => rest[i].x * sideSign > 0.015 * (info?.stature ?? 7.68));
    if (sideArm.length < 48) {
      throw new Error('Not enough ' + side + ' arm vertices to anchor the hand carry frame: ' + sideArm.length);
    }
    const ids = sideArm
      .sort((a, b) => rest[a].distanceToSquared(wrist) - rest[b].distanceToSquared(wrist))
      .slice(0, 48);
    const centre = ids.reduce((s, i) => s.add(rest[i]), V()).divideScalar(ids.length);
    const offsets = ids.map(i => rest[i].clone().sub(centre));
    const first = offsets.reduce((a, b) => b.lengthSq() > a.lengthSq() ? b : a).clone().normalize();
    const across = d => d.clone().addScaledVector(first, -d.dot(first));
    const second = across(offsets.reduce((a, b) => across(b).lengthSq() > across(a).lengthSq() ? b : a)).normalize();
    const weights = offsets.map(d => [d.dot(first), d.dot(second)]);
    const frame = points => {
      const middle = points.reduce((s, p) => s.add(p), V()).divideScalar(points.length);
      const a = V(), b = V();
      points.forEach((p, k) => {
        const d = p.clone().sub(middle);
        a.addScaledVector(d, weights[k][0]);
        b.addScaledVector(d, weights[k][1]);
      });
      return {middle, rotation: basis(a, b)};
    };
    return {side, hand, matrix, ids, frame, rest: frame(ids.map(i => rest[i]))};
  });
  markProfilePhase('hand carry anchor fitting');
  const carry = buffer => {
    for (const {hand, matrix, ids, frame, rest: from} of carried) {
      const to = frame(ids.map(i => V().fromArray(buffer, i * 3)));
      hand.matrix.makeTranslation(to.middle.x, to.middle.y, to.middle.z)
        .multiply(to.rotation).multiply(from.rotation.clone().transpose())
        .multiply(new THREE.Matrix4().makeTranslation(-from.middle.x, -from.middle.y, -from.middle.z))
        .multiply(matrix);
      hand.matrixWorldNeedsUpdate = true;
    }
  };
  /** A hand is rigid, so it is lifted as a whole rather than squashed. */
  const handPoint = V();
  const restHandsOnFloor = () => {
    if (!contactOn) return;
    for (const {hand} of carried) {
      let lowest = Infinity;
      hand.traverse(child => {
        const p = child.geometry?.getAttribute('position');
        if (!p) return;
        const matrix = new THREE.Matrix4();
        for (let o = child; o !== hand; o = o.parent) { o.updateMatrix(); matrix.premultiply(o.matrix); }
        matrix.premultiply(hand.matrix);
        const step = Math.max(1, p.count / 300 | 0);
        for (let i = 0; i < p.count; i += step) {
          lowest = Math.min(lowest, handPoint.fromBufferAttribute(p, i).applyMatrix4(matrix).z);
        }
      });
      if (lowest < floor) hand.matrix.elements[14] += floor - lowest;
    }
  };
  const follow = buffer => {
    for (const [i, links, weights] of tied) {
      let x = 0, y = 0, z = 0;
      for (let j = 0; j < links.length; j++) {
        const l = links[j], w = weights[j];
        x += w * (buffer[l] - restFlat[l]);
        y += w * (buffer[l + 1] - restFlat[l + 1]);
        z += w * (buffer[l + 2] - restFlat[l + 2]);
      }
      const o = i * 3;
      buffer[o] = restFlat[o] + x; buffer[o + 1] = restFlat[o + 1] + y; buffer[o + 2] = restFlat[o + 2] + z;
    }
  };

  const pose = Object.fromEntries(JOINTS.map(j => [j.name, 0]));
  // With the card bending the drawn mesh, the processor only needs the vertices
  // other systems read: jiggle anchors, wrists, garments and the skirt outline.
  let trunkSample = null; // every third trunk vertex, made on first use
  let anchorIds = [], probe = null, probeKey = '';
  // wantGpu: false, true (every step, checked against the processor) or 'fast'
  // (bend only, while drawing).
  let wantGpu = false, needFull = false, onGpu = false, gpu = null, bendRig = null, renderer = null;
  let gpuValidationPending = false, gpuError = null;
  const probeList = () => {
    trunkSample ??= trunk.filter((_, i) => i % 3 === 0);
    const linked = followers.ids();
    if (probe && linked.key === probeKey) return probe;
    probeKey = linked.key;
    const wanted = new Set([...anchorIds, ...trunkSample, ...carried.flatMap(c => c.ids), ...linked.ids]);
    for (const [i, links] of tied) if (wanted.has(i)) for (const l of links) wanted.add(l / 3);
    probe = Uint32Array.from(wanted);
    return probe;
  };
  const rig = () => {
    if (gpu) return gpu;
    const inRegion = new Set(region);
    const around = Array.from({length: n}, () => []);
    for (const list of faces) {
      for (let i = 0; i < list.length; i += 3) {
        const a = list[i], b = list[i + 1], c = list[i + 2];
        around[a].push([b, c]);
        around[b].push([c, a]);
        around[c].push([a, b]);
      }
    }
    const ties = new Array(n);
    for (const [i, links, shares] of tied) {
      ties[i] = links.map((link, k) => [link / 3, shares[k]]);
    }
    gpu = createGpuPose({THREE, renderer, bodyGroup, parts, bones, data: {
      count: n,
      rest: restFlat,
      restNormal: Float32Array.from(restNormal.flatMap(v => v.toArray())),
      detail, mask, boneIds, weights, iterations: ITERATIONS,
      faces: around,
      ties,
      bent: Float32Array.from({length: n}, (_, i) => busy[i] && !isTied.has(i) ? 1 : 0),
      neighbours: Array.from({length: n}, (_, i) =>
        inRegion.has(i) ? Array.from(adjacency[i], j => [j]) : null)
    }});
    return gpu;
  };
  const fastRig = () => {
    if (bendRig) return bendRig;
    // The bridge has no bones of its own here: it blends those of the legs it joins.
    const ids = boneIds.slice(), shares = weights.slice();
    for (const [i, links, linkWeights] of tied) {
      const total = new Map();
      links.forEach((l, k) => {
        for (let e = l / 3 * 4; e < l / 3 * 4 + 4; e++) {
          total.set(boneIds[e], (total.get(boneIds[e]) ?? 0) + weights[e] * linkWeights[k]);
        }
      });
      const top = [...total].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = top.reduce((s, [, w]) => s + w, 0) || 1;
      for (let k = 0; k < 4; k++) { ids[i * 4 + k] = top[k]?.[0] ?? 0; shares[i * 4 + k] = (top[k]?.[1] ?? 0) / sum; }
    }
    bendRig = createGpuBend({THREE, bodyGroup, parts, boneIds: ids, weights: shares, bones});
    return bendRig;
  };
  /** Draw either the processor-posed copies or the card-posed source meshes. */
  const present = useGpu => {
    if (useGpu === onGpu) return;
    onGpu = useGpu;
    for (const part of parts) part.mesh.visible = !useGpu && part.wasVisible;
    const visible = k => parts[k].wasVisible;
    if (useGpu === true) rig().show(visible);
    else gpu?.show(null);
    if (useGpu === 'fast') fastRig().show(visible);
    else bendRig?.show(null);
  };
  const bones = Array.from({length: 14}, () => ({q: new THREE.Quaternion(), t: V()}));
  const headPivot = skeleton.neck?.position.clone() ?? skeleton.head?.position.clone() ?? V();
  let headRestMatrix = null;
  if (head) {
    head.updateMatrix();
    headRestMatrix = head.matrix.clone();
    head.matrixAutoUpdate = false;
  }
  const headRootMatrix = new THREE.Matrix4();
  const headPivotMatrix = new THREE.Matrix4();
  const headTurnMatrix = new THREE.Matrix4();
  const headUnpivotMatrix = new THREE.Matrix4();
  const headUnitScale = V(1, 1, 1);
  const updateHeadPose = () => {
    if (!head || !headRestMatrix) return;
    headRootMatrix.compose(bones[13].t, bones[13].q, headUnitScale);
    headPivotMatrix.makeTranslation(headPivot.x, headPivot.y, headPivot.z);
    headTurnMatrix.makeRotationX(pose.headPitch * Math.PI / 180);
    headUnpivotMatrix.makeTranslation(-headPivot.x, -headPivot.y, -headPivot.z);
    // The head is separate in bodyGroup coordinates: inherit the torso root
    // transform and pitch around the neck pivot rather than the origin.
    head.matrix.copy(headRootMatrix).multiply(headPivotMatrix)
      .multiply(headTurnMatrix).multiply(headUnpivotMatrix).multiply(headRestMatrix);
    head.matrixWorldNeedsUpdate = true;
  };
  const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
  const about = (axis, angle) => new THREE.Quaternion().setFromAxisAngle(axis, angle);
  const setBone = (bone, parent, centre, local) => {
    // Rotate about the rest-space joint, then apply the parent transform.
    bone.t.copy(centre).sub(centre.clone().applyQuaternion(local)).applyQuaternion(parent.q).add(parent.t);
    bone.q.copy(parent.q).multiply(local);
  };
  const floor = info?.floorZ ?? -4.54, sole = V();
  const still0 = {q: new THREE.Quaternion(), t: V()};
  // How deep each vertex may sink before it carries the body.
  const give = new Float32Array(n).fill(GIVE_FIRM);
  let softness = null; // (source mesh, vertex) => 0..1, from the soft skin
  const updateGive = () => {
    give.fill(GIVE_FIRM);
    if (softness) {
      for (const {source, weld} of parts) {
        for (let i = 0; i < weld.length; i++) give[weld[i]] = GIVE_FIRM + GIVE_FLESH * softness(source, i) ** 2;
      }
    }
    for (const [i, , weight] of chest) give[i] += GIVE_BREAST * weight;
  };
  // The head and hands are separate meshes; a few of their points are enough.
  const samples = object => {
    const out = [], inverse = bodyGroup.matrixWorld.clone().invert(), matrix = new THREE.Matrix4();
    object.updateWorldMatrix(true, true);
    object.traverse(child => {
      const p = child.geometry?.getAttribute('position');
      if (!p || child.userData.noContact) return;
      matrix.multiplyMatrices(inverse, child.matrixWorld);
      const step = Math.max(1, p.count / 300 | 0);
      for (let i = 0; i < p.count; i += step) out.push(V().fromBufferAttribute(p, i).applyMatrix4(matrix));
    });
    return out;
  };
  const extraSupport = [
    ...(head ? [{bone: 13, points: samples(head)}] : []),
    ...handRefs.map(({side, hand}) => ({bone: side === 'left' ? 2 : 7, points: samples(hand)}))
  ];
  let contactOn = true;
  const updateBones = () => {
    const r = Math.PI / 180;
    // The root carries everything: it bends at the hips, or tips the whole body.
    const hips = limbs[1].hip;
    setBone(bones[0], still0, V(0, hips.y, hips.z), about(X, (pose.recline - pose.lean) * r));
    bones[0].t.z += pose.bob / 100;
    const lumbar = bones[12], chestBone = bones[13], curve = about(X, -pose.spine / 2 * r);
    setBone(lumbar, bones[0], skeleton.spine.position, curve);
    setBone(chestBone, lumbar, skeleton.chest.position, curve);
    const pelvis = bones[11];
    setBone(pelvis, bones[0], skeleton.pelvis.position, about(Y, pose.tilt * r).multiply(about(V(0, 0, 1), pose.turn * r)));
    for (const l of limbs) {
      const [upper, fore, thigh, shin, foot] = bones.slice(l.side < 0 ? 1 : 6);
      const a = key => pose[l.key + key] * r;
      if (info) {
        // Keep authored shoulder-shape elevation separate from the sagittal swing.
        const lift = -l.side * a('Shoulder');
        const swing = a('ShoulderSwing');
        // Positive reach crosses the arm towards the midline; mirroring the
        // sign keeps left/right controls anatomically symmetric.
        const reach = l.side * a('ShoulderReach');
        // The slider is positive internal rotation on both sides. The resting
        // humeral axis is a mirrored direction vector, so its signed angle must
        // also mirror (left negative, right positive) to produce the same
        // anatomical rotation under sagittal reflection.
        const internalRotation = l.side * a('ShoulderRotation');
        const bend = a('Elbow');
        const reachRotation = about(Z, reach);
        const swingRotation = about(X, swing);
        const liftRotation = about(Y, lift);
        const axialRotation = about(l.axis, internalRotation);
        // In shape mode the generated mesh already includes elevation. Conjugating
        // the complete arm rotation by that lift preserves the same final pose.
        // Choose the humeral plane before swinging the arm forward/back.
        // Applying reach after swing rotates the already-forward arm through
        // the torso and can make the wrist jump to the opposite side.
        const upperRotation = swingRotation.clone().multiply(reachRotation);
        if (useShapes) {
          upperRotation.multiply(liftRotation).multiply(axialRotation)
            .multiply(liftRotation.clone().invert());
        } else {
          upperRotation.multiply(liftRotation).multiply(axialRotation);
        }
        setBone(upper, chestBone, l.shoulder, upperRotation);
        const elbowCentre = useShapes
          ? l.elbow.clone().sub(l.shoulder).applyQuaternion(liftRotation).add(l.shoulder)
          : l.elbow;
        // The elbow hinge stays fixed to the elevated humerus; humeral axial
        // rotation is inherited from the upper bone and does not move the elbow.
        const hinge = useShapes ? X.clone().applyQuaternion(liftRotation) : X;
        setBone(fore, upper, elbowCentre, about(hinge, bend));
      }
      // Positive moves either leg away from the middle.
      const out = l.side * a('HipSide');
      setBone(thigh, pelvis, l.hip, about(Y, -out).multiply(about(X, a('Hip') + pose.lean * r)));
      setBone(shin, thigh, l.knee, about(X, -a('Knee')));
      setBone(foot, shin, l.ankle, about(Y, out).multiply(about(X, a('Ankle'))));
    }
    // Raise or lower the whole body so that the lowest sole touches the floor.
    let lowest = Infinity;
    // Lying with contact on, the feet carry weight through their own vertices.
    for (const l of pose.recline && contactOn ? [] : limbs) {
      const foot = bones[(l.side < 0 ? 1 : 6) + 4];
      for (const y of [l.ankle.y - 0.035 * l.H, l.ankle.y + 0.1 * l.H]) {
        sole.set(l.ankle.x, y, floor).applyQuaternion(foot.q).add(foot.t);
        lowest = Math.min(lowest, sole.z - pose.bob / 100);
      }
    }
    // Lying down, the back or front reaches the floor before the soles do.
    // With contact on, soft tissue gives way first, so the body rests on what is
    // firm and the flesh around it is squashed flat.
    if (pose.recline) {
      const reach = (point, bone, sink) => {
        sole.copy(point).applyQuaternion(bones[bone].q).add(bones[bone].t);
        lowest = Math.min(lowest, sole.z + sink - pose.bob / 100);
      };
      for (let i = 0; i < n; i++) {
        // Without contact nothing stops a sinking arm, so only the trunk carries.
        if (contactOn || (!arm[i] && i % 7 === 0)) reach(rest[i], boneIds[i * 4], contactOn ? give[i] : 0);
      }
      if (contactOn) {
        for (const {bone, points} of extraSupport) for (const point of points) reach(point, bone, 0);
      }
    }
    for (const bone of bones) bone.t.z += floor - lowest + pose.lift / 100;
  };

  const target = new Float32Array(n * 3), rotation = new Float32Array(n * 4);
  const normals = new Float32Array(n * 3);
  const soft = new Float32Array(n * 3), q = new THREE.Quaternion(), v = V(), d = V(), t = V();
  // Posed soft-skin displacement, and the pose without it: the skeleton motion
  // that drives the soft skin must not contain the soft skin's own answer.
  const touch = new Float32Array(n * 3), bare = new Float32Array(n * 3), previous = new Float32Array(n * 3);
  /** Rest-space shape changes of the current pose: muscles and shoulders. */
  const shapeOffsets = () => {
    const bulge = scratch.fill(0);
    swell.bulge(bulge, pose);
    morph(bulge);
    applyShoulderGirdleSkin(bulge);
    muscles.bulge(bulge, muscleBone);
    // The chest muscle under the breast draws it up as the arm rises.
    for (const [i, side, weight] of chest) {
      bulge[i * 3 + 2] += weight * 0.012 * info.stature * Math.sin(pose[side + 'Shoulder'] * Math.PI / 180);
    }
    return bulge;
  };
  /** Bend one welded vertex: writes target and rotation. */
  const blend = (i, bulge) => {
      // Dual quaternion blend: (x,y,z,w) rotation plus dual part (ex,ey,ez,ew).
      let x = 0, y = 0, z = 0, w = 0, ex = 0, ey = 0, ez = 0, ew = 0;
      for (let e = i * 4; e < i * 4 + 4; e++) {
        const weight = weights[e];
        if (!weight) continue;
        const {q: b, t: m} = bones[boneIds[e]];
        const s = x * b.x + y * b.y + z * b.z + w * b.w < 0 ? -weight : weight;
        x += s * b.x; y += s * b.y; z += s * b.z; w += s * b.w;
        ex += s * 0.5 * (m.x * b.w + m.y * b.z - m.z * b.y);
        ey += s * 0.5 * (-m.x * b.z + m.y * b.w + m.z * b.x);
        ez += s * 0.5 * (m.x * b.y - m.y * b.x + m.z * b.w);
        ew -= s * 0.5 * (m.x * b.x + m.y * b.y + m.z * b.z);
      }
      const len = Math.sqrt(x * x + y * y + z * z + w * w);
      x /= len; y /= len; z /= len; w /= len; ex /= len; ey /= len; ez /= len; ew /= len;
      rotation[i * 4] = x; rotation[i * 4 + 1] = y; rotation[i * 4 + 2] = z; rotation[i * 4 + 3] = w;
      const px = restFlat[i * 3] + bulge[i * 3], py = restFlat[i * 3 + 1] + bulge[i * 3 + 1];
      const pz = restFlat[i * 3 + 2] + bulge[i * 3 + 2];
      const tx = 2 * (y * pz - z * py), ty = 2 * (z * px - x * pz), tz = 2 * (x * py - y * px);
      target[i * 3] = px + w * tx + y * tz - z * ty + 2 * (w * ex - ew * x + y * ez - z * ey);
      target[i * 3 + 1] = py + w * ty + z * tx - x * tz + 2 * (w * ey - ew * y + z * ex - x * ez);
      target[i * 3 + 2] = pz + w * tz + x * ty - y * tx + 2 * (w * ez - ew * z + x * ey - y * ex);
  };
  /** Gather the live soft-skin offsets once for both GPU and CPU posing. */
  const gatherSoft = () => {
    soft.fill(0);
    for (const {source, weld, original} of parts) {
      const a = source.geometry.getAttribute('position').array;
      for (let i = 0; i < weld.length; i++) {
        for (let k = 0; k < 3; k++) soft[weld[i] * 3 + k] = a[i * 3 + k] - original[i * 3 + k];
      }
    }
  };
  // Vertices that only belong to hidden caps take no part in contact.
  let contact = null;
  const contactRig = () => {
    if (contact) return contact;
    const segment = new Int8Array(n).fill(-1);
    for (const {source, weld, wasVisible} of parts) {
      if (wasVisible ?? source.visible) for (const w of weld) segment[w] = SEGMENT[boneIds[w * 4]];
    }
    // Trunk is segments 0 and 1; see SEGMENT for the limbs.
    const jointed = [2, 6].flatMap(a => [[a, a + 1], [a + 2, a + 3], [0, a + 2], [1, a + 2]]);
    const count = 1 + Math.max(...SEGMENT);
    const shares = new Float32Array(n * count);
    for (let e = 0; e < n * 4; e++) shares[(e >> 2) * count + SEGMENT[boneIds[e]]] += weights[e];
    return contact = createContact({rest: restFlat, adjacency, segment, jointed, shares});
  };
  const posedNormals = new Float32Array(n * 3);
  /** The posed elbows, knees and hips, for contact inside their bends. */
  const hinges = () => limbs.flatMap(l => {
    const base = l.side < 0 ? 1 : 6, arm = l.side < 0 ? 2 : 6, leg = arm + 2;
    // With generated shoulder shapes the arm is already raised before bones act.
    const lift = useShapes ? -l.side * pose[l.key + 'Shoulder'] * Math.PI / 180 : 0;
    const raised = p => p.clone().sub(l.shoulder).applyAxisAngle(Y, lift).add(l.shoulder);
    // [point, bone that carries it] for the joint and its two neighbours.
    const joint = (points, proximal, distal) => ({proximal, distal,
      atRest: points.map(([point]) => point.toArray()),
      ...Object.fromEntries(['pivot', 'near', 'far'].map((name, k) => {
        const [point, bone] = points[k];
        return [name, point.clone().applyQuaternion(bones[bone].q).add(bones[bone].t).toArray()];
      }))});
    const out = [
      joint([[l.knee, base + 2], [l.hip, 11], [l.ankle, base + 3]], [leg], [leg + 1]),
      joint([[l.hip, 11], [skeleton.spine.position, 0], [l.knee, base + 2]], [0, 1], [leg])
    ];
    if (info) {
      out.push(joint([[raised(l.elbow), base], [l.shoulder, 13], [raised(skeleton[l.key + 'Wrist'].position), base + 1]],
        [arm], [arm + 1]));
    }
    return out;
  });
  /** Keep the posed surface out of the floor and out of itself. */
  const collide = () => {
    if (!contactOn) return;
    for (let i = 0; i < n; i++) {
      const o = i * 3, r = i * 4, {x: nx, y: ny, z: nz} = restNormal[i];
      const x = rotation[r], y = rotation[r + 1], z = rotation[r + 2], w = rotation[r + 3];
      const tx = 2 * (y * nz - z * ny), ty = 2 * (z * nx - x * nz), tz = 2 * (x * ny - y * nx);
      posedNormals[o] = nx + w * tx + y * tz - z * ty;
      posedNormals[o + 1] = ny + w * ty + z * tx - x * tz;
      posedNormals[o + 2] = nz + w * tz + x * ty - y * tx;
    }
    contactRig().apply(target, posedNormals, floor, hinges());
  };
  /** Deep bends and lying down need contact, which reads every posed vertex. */
  const touching = () => contactOn && (pose.recline !== 0 || pose.lean > 30 || pose.spine > 25
    || ['left', 'right'].some(side => pose[side + 'Knee'] > 70 || pose[side + 'Hip'] > 50
      || pose[side + 'Elbow'] > 90 || pose[side + 'ShoulderReach'] > 30 || pose[side + 'ShoulderReach'] < -30));
  const deform = (gather = true) => {
    if (gather) gatherSoft();
    const bulge = shapeOffsets();
    for (let i = 0; i < n; i++) blend(i, bulge);
    const mushed = relax(target.slice());
    for (let i = 0; i < n; i++) {
      const j = i * 3, r = i * 4, m = mask[i];
      const x = rotation[r], y = rotation[r + 1], z = rotation[r + 2], w = rotation[r + 3];
      let px = detail[j], py = detail[j + 1], pz = detail[j + 2];
      let tx = 2 * (y * pz - z * py), ty = 2 * (z * px - x * pz), tz = 2 * (x * py - y * px);
      const vx = px + w * tx + y * tz - z * ty, vy = py + w * ty + z * tx - x * tz;
      const vz = pz + w * tz + x * ty - y * tx;
      px = soft[j]; py = soft[j + 1]; pz = soft[j + 2];
      let dx = 0, dy = 0, dz = 0;
      // Most vertices carry no soft-skin offset.
      if (px || py || pz) {
        tx = 2 * (y * pz - z * py); ty = 2 * (z * px - x * pz); tz = 2 * (x * py - y * px);
        dx = px + w * tx + y * tz - z * ty; dy = py + w * ty + z * tx - x * tz;
        dz = pz + w * tz + x * ty - y * tx;
      }
      target[j] += m * (mushed[j] + vx - target[j]) + dx;
      target[j + 1] += m * (mushed[j + 1] + vy - target[j + 1]) + dy;
      target[j + 2] += m * (mushed[j + 2] + vz - target[j + 2]) + dz;
      touch[j] = dx; touch[j + 1] = dy; touch[j + 2] = dz;
    }
  };

  const busy = new Uint8Array(n);
  for (let i = 0; i < n; i++) busy[i] = mask[i] > 0.01 ? 1 : 0;
  for (const [i] of swell.list) busy[i] = 1;
  for (const {skin: list} of muscles.list) for (const [i] of list) busy[i] = 1;
  for (const [i] of chest) busy[i] = 1;
  for (const [i] of tied) busy[i] = 1;
  for (const i of upperWeld ?? []) if (armWeld.has(i)) busy[i] = 1;
  for (const part of parts) part.welded = Uint32Array.from(part.index, i => part.weld[i]);
  const faces = parts.map(({weld, index}) => {
    const list = [];
    for (let i = 0; i < index.length; i += 3) {
      const a = weld[index[i]], b = weld[index[i + 1]], c = weld[index[i + 2]];
      if (busy[a] || busy[b] || busy[c]) list.push(a, b, c);
    }
    return Uint32Array.from(list);
  });
  // Feet and chest never reach a garment at the hips, so they are left out.
  const trunk = Uint32Array.from(rest.keys()).filter(i => !armWeld.has(i) && rest[i].z > -3.2 && rest[i].z < 0.6);
  markProfilePhase('pose setup before followers');
  const followers = createFollowers({THREE, bodyGroup, garments, rest, allowed: i => !armWeld.has(i)});
  markProfilePhase('garment follower preprocessing');
  let active = false, last = null, still = 0;
  const show = on => {
    if (on === active) return;
    active = on;
    for (const part of parts) {
      if (on) { part.wasVisible = part.source.visible; part.source.visible = false; part.mesh.visible = part.wasVisible; }
      else { part.source.visible = part.wasVisible; part.mesh.visible = false; }
    }
    onGpu = false;
    gpu?.show(null);
    bendRig?.show(null);
    followers.show(on);
    if (!on) for (const {hand, matrix} of carried) { hand.matrix.copy(matrix); hand.matrixWorldNeedsUpdate = true; }
    if (on) { if (info) KEYS.forEach(shape); updateBones(); updateHeadPose(); previous.set(restFlat); still = 0; last = null; }
    else updateHeadPose();
  };

  /** Normals and positions of the processor-posed copies. */
  const write = () => {
    normals.fill(0);
    // A contact can move skin that never bends, so then every face counts.
    const pressed = contactOn ? contact?.pressed : null;
    const touched = pressed?.some(Boolean);
    for (const list of touched ? parts.map(part => part.welded) : faces) {
      for (let i = 0; i < list.length; i += 3) {
        const a = list[i], b = list[i + 1], c = list[i + 2];
        const p = a * 3, r = b * 3, s = c * 3;
        const ex = target[r] - target[p], ey = target[r + 1] - target[p + 1], ez = target[r + 2] - target[p + 2];
        const gx = target[s] - target[p], gy = target[s + 1] - target[p + 1], gz = target[s + 2] - target[p + 2];
        const fx = ey * gz - ez * gy, fy = ez * gx - ex * gz, fz = ex * gy - ey * gx;
        normals[p] += fx; normals[p + 1] += fy; normals[p + 2] += fz;
        normals[r] += fx; normals[r + 1] += fy; normals[r + 2] += fz;
        normals[s] += fx; normals[s + 1] += fy; normals[s + 2] += fz;
      }
    }
    for (const {source, geometry, weld} of parts) {
      const p = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
      const authored = source.geometry.getAttribute('normal').array, at = p.array, out = normal.array;
      for (let i = 0; i < weld.length; i++) {
        const w = weld[i], o = w * 3, j = i * 3;
        at[j] = target[o]; at[j + 1] = target[o + 1]; at[j + 2] = target[o + 2];
        let nx = authored[j], ny = authored[j + 1], nz = authored[j + 2];
        // Bent skin also takes the change between its posed and resting normals.
        const bent = (busy[w] && !isTied.has(w)) || (touched && pressed[w]);
        if (bent) { nx -= restNormal[w].x; ny -= restNormal[w].y; nz -= restNormal[w].z; }
        const r = w * 4, qx = rotation[r], qy = rotation[r + 1], qz = rotation[r + 2], qw = rotation[r + 3];
        const tx = 2 * (qy * nz - qz * ny), ty = 2 * (qz * nx - qx * nz), tz = 2 * (qx * ny - qy * nx);
        nx += qw * tx + qy * tz - qz * ty;
        ny += qw * ty + qz * tx - qx * tz;
        nz += qw * tz + qx * ty - qy * tx;
        if (bent) {
          const scale = 1 / (Math.sqrt(normals[o] ** 2 + normals[o + 1] ** 2 + normals[o + 2] ** 2) || 1);
          nx += normals[o] * scale; ny += normals[o + 1] * scale; nz += normals[o + 2] * scale;
        }
        const unit = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        out[j] = nx * unit; out[j + 1] = ny * unit; out[j + 2] = nz * unit;
      }
      p.needsUpdate = normal.needsUpdate = true;
      geometry.boundingSphere = null;
      geometry.boundingBox = null;
    }
  };

  // The card poses the rendered surface; the processor updates only the
  // sparse vertices read by hands, garment collision and attachment followers.
  const bendProbe = () => {
    gatherSoft();
    const bulge = shapeOffsets();
    if (onGpu === 'fast') fastRig().update(bulge);
    else rig().update(bulge, soft);
    for (const i of probeList()) {
      blend(i, bulge);
      const j = i * 3;
      const x = rotation[i * 4], y = rotation[i * 4 + 1];
      const z = rotation[i * 4 + 2], w = rotation[i * 4 + 3];
      const px = soft[j], py = soft[j + 1], pz = soft[j + 2];
      const tx = 2 * (y * pz - z * py);
      const ty = 2 * (z * px - x * pz);
      const tz = 2 * (x * py - y * px);
      bare[j] = target[j]; bare[j + 1] = target[j + 1]; bare[j + 2] = target[j + 2];
      target[j] += px + w * tx + y * tz - z * ty;
      target[j + 1] += py + w * ty + z * tx - x * tz;
      target[j + 2] += pz + w * tz + x * ty - y * tx;
    }
  };

  /** Compare every GPU-produced welded position with the CPU reference. */
  const compareGpu = () => {
    if (onGpu !== true || !gpu) return null;
    const card = gpu.read();
    deform(false);
    follow(target);
    let worst = 0, total = 0;
    for (let i = 0; i < n * 3; i += 3) {
      const d = Math.hypot(card[i] - target[i], card[i + 1] - target[i + 1], card[i + 2] - target[i + 2]);
      worst = Math.max(worst, d);
      total += d;
    }
    return {worst, mean: total / n};
  };

  /** Bring the processor-posed copies up to date, for picking them with a ray. */
  function sync() {
    if (!active || !onGpu || last === null) return;
    deform();
    follow(target);
    collide();
    carry(target);
    restHandsOnFloor();
    write();
  }

  function update(time = performance.now() / 1000) {
    if (!active) {
      updateBones();
      updateHeadPose();
      if (overlay.visible) { overlay.update(posedSkeleton()); muscleOverlay.update(muscleBone); }
      return;
    }
    last = time;
    updateBones();
    updateHeadPose();
    present(!needFull && !touching() && (wantGpu === 'fast' || renderer !== null) ? wantGpu : false);
    if (onGpu) {
      bendProbe();
      if (onGpu === true && gpuValidationPending) {
        gpuValidationPending = false;
        const error = compareGpu();
        if (error && (error.worst > 0.002 || error.mean > 0.0002)) {
          gpuError = error;
          wantGpu = false;
          console.warn('GPU pose differs from the CPU reference; falling back to CPU posing.', error);
          present(false);
          for (let i = 0; i < n * 3; i++) bare[i] = target[i] - touch[i];
        }
      }
    } else {
      deform();
      for (let i = 0; i < n * 3; i++) bare[i] = target[i] - touch[i];
    }
    follow(target);
    follow(bare);
    let travel = 0;
    const moved = i => {
      for (let k = i * 3; k < i * 3 + 3; k++) {
        travel = Math.max(travel, Math.abs(bare[k] - previous[k]));
        previous[k] = bare[k];
      }
    };
    if (onGpu) for (const i of probe) moved(i);
    else for (let i = 0; i < n; i++) moved(i);
    still = travel < 1e-4 ? still + 1 : 0;
    if (!onGpu) collide();
    carry(target);
    restHandsOnFloor();
    if (!onGpu) write();
    followers.update(target, rotation);
    // Read the hand rig after both its phalanx pose and the wrist carry are current.
    if (overlay.visible) { overlay.update(posedSkeleton()); muscleOverlay.update(muscleBone); }
    // Once back at the fitting pose and settled, hand over to the source meshes.
    if (Object.values(pose).every(a => a === 0) && still >= 2) show(false);
  }

  function setPose(next = {}) {
    let any = false;
    for (const {name, min, max} of JOINTS) {
      pose[name] = Math.min(max, Math.max(min, next[name] ?? 0));
      any ||= pose[name] !== 0;
    }
    if (any) show(true);
  }

  // Joint positions in the current pose, for the overlay.
  const posedSkeleton = () => {
    updateBones();
    const out = Object.fromEntries(Object.entries(skeleton).map(([name, j]) => [name, j.position.clone()]));
    const carry = (name, bone) => out[name]?.applyQuaternion(bone.q).add(bone.t);
    for (const name of ['pelvis', 'leftHip', 'rightHip']) carry(name, bones[11]);
    carry('spine', bones[0]);
    carry('chest', bones[12]);
    for (const name of ['neck', 'head', 'leftShoulder', 'rightShoulder']) carry(name, bones[13]);
    if (out.head && out.neck) out.head.sub(out.neck)
      .applyAxisAngle(X, pose.headPitch * Math.PI / 180).add(out.neck);
    updateHeadPose();
    if (shoulderGirdle) {
      for (const side of ['left', 'right']) {
        const markers = shoulderGirdle.pose(side, pose[side + 'Shoulder'],
          pose[side + 'ShoulderRotation']);
        for (const [part, position] of Object.entries(markers)) {
          out[side + part]?.copy(position).applyQuaternion(bones[13].q).add(bones[13].t);
        }
      }
    }
    for (const l of limbs) {
      const [upper, fore, thigh, shin, foot] = bones.slice(l.side < 0 ? 1 : 6);
      const move = (part, bone) => out[l.key + part]?.applyQuaternion(bone.q).add(bone.t);
      move('Knee', thigh);
      move('Ankle', shin);
      move('Toe', foot);
      if (!info) continue;
      // Generated shoulder geometry supplies the lift; the upper bone adds swing.
      if (useShapes) {
        const lift = -l.side * pose[l.key + 'Shoulder'] * Math.PI / 180;
        for (const part of handRig ? ['Elbow', 'Wrist'] : ['Elbow', 'Wrist', 'Fingertip']) {
          out[l.key + part]?.sub(l.shoulder).applyAxisAngle(Y, lift).add(l.shoulder);
        }
      }
      move('Elbow', upper);
      move('Wrist', fore);
      move('Fingertip', fore);
    }
    const liveHands = handRig?.jointPositions?.();
    for (const {side, hand} of carried) {
      const digits = liveHands?.[side];
      if (!digits) continue;
      for (const digit of HAND_DIGITS) {
        const cap = digit[0].toUpperCase() + digit.slice(1), points = digits[digit];
        if (!points) continue;
        for (const [suffix, key] of handChain(digit)) {
          const name = side + cap + suffix;
          if (out[name]) out[name].copy(points[key]).applyMatrix4(hand.matrix);
        }
      }
    }
    return out;
  };
  function showSkeleton(on) {
    overlay.visible = on;
    if (on) { overlay.update(posedSkeleton()); muscleOverlay.update(muscleBone); }
  }

  /** Map a hit on a posed copy back to the same spot on its source mesh. */
  function toRestHit(hit) {
    const part = parts.find(p => p.mesh === hit.object);
    if (!part) return hit;
    const {a, b, c} = hit.face;
    const local = part.mesh.worldToLocal(hit.point.clone());
    const posedCorners = [a, b, c].map(i => V().fromBufferAttribute(part.geometry.getAttribute('position'), i));
    const bary = THREE.Triangle.getBarycoord(local, ...posedCorners, V());
    const corners = [a, b, c].map(i => V().fromBufferAttribute(part.source.geometry.getAttribute('position'), i));
    const point = corners[0].clone().multiplyScalar(bary.x)
      .addScaledVector(corners[1], bary.y).addScaledVector(corners[2], bary.z);
    part.source.updateWorldMatrix(true, false);
    return {...hit, object: part.source, point: part.source.localToWorld(point),
      face: {...hit.face, normal: THREE.Triangle.getNormal(...corners, V())}};
  }

  updateGive();
  markProfilePhase('remaining rig setup');
  report.timings = {
    totalMs: Number((performance.now() - profileStartedAt).toFixed(1)),
    phases: profilePhases
  };
  return {muscles: () => muscles.state(muscleBone), report: () => report, skeleton, posedSkeleton, showSkeleton, pose, setPose, update, toRestHit, meshes: parts.map(p => p.mesh),
    /** Skeleton motion of every welded vertex, without soft-skin offsets. */
    get motion() { return active && last !== null ? {parts, points: bare, rotation} : null; },
    /** Posed hips and legs without the arms, and the pelvis motion, for garment collision. */
    get posedBody() {
      return active && last !== null ? {pelvis: bones[11], points: target, ids: onGpu ? trunkSample : trunk} : null;
    },
    sync,
    /** Floor and body-to-body contact; on by default. */
    set contact(on) { contactOn = Boolean(on); },
    get contact() { return contactOn; },
    /** True while the pose is drawn on the processor for the sake of contact. */
    get contactNeedsVertices() { return active && touching(); },
    /** How soft each source vertex is, 0..1, which sets how far it squashes. */
    set softness(of) { softness = of; updateGive(); },
    /** Assign the renderer only when float color render targets are supported. */
    set renderer(value) {
      renderer = value?.extensions?.has?.("EXT_color_buffer_float") ? value : null;
      gpuValidationPending = Boolean(renderer?.isWebGLRenderer);
    },
    get canUseGpu() { return renderer !== null; },
    get gpuError() { return gpuError; },
    /** Maximum and mean positional difference between GPU output and CPU reference. */
    compareGpu,
    /** Per-pass GPU buffer summaries for hardware diagnostics. */
    inspectGpu: () => gpu?.inspect?.() ?? null,
    /** Bend the drawn body on the graphics card. */
    set gpu(on) {
      const next = on === 'fast' ? 'fast' : Boolean(on);
      if (next === true && wantGpu !== true) {
        gpuError = null;
        gpuValidationPending = Boolean(renderer?.isWebGLRenderer);
      }
      wantGpu = next;
    },
    get gpu() { return wantGpu; },
    /** True while something reads every posed vertex, which needs the processor. */
    set needsVertices(on) { needFull = Boolean(on); },
    get needsVertices() { return needFull; },
    /** Whether GPU skinning is currently drawing (it can temporarily fall back to CPU). */
    get usingGpu() { return onGpu; },
    /** The vertices the soft skin reads motion from: [{mesh, index}]. */
    set anchors(list) {
      const welds = new Map(parts.map(p => [p.source, p.weld]));
      anchorIds = list.flatMap(({mesh, index}) => welds.has(mesh) ? [welds.get(mesh)[index]] : []);
      probe = null;
    }, get active() { return active; }};
}
