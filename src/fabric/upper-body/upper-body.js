/**
 * Upper-body parametric surface: trunk, neck, shoulders and forearms as one
 * indexed manifold in studio coordinates (Z up, +Y front, -X body-left).
 * The forearms terminate in buried wrist caps; visible palms and fingers are
 * supplied exclusively by the separately attached SDF hand surfaces.
 */
import {applyNailTexture} from '../nail-texture.js';
import * as THREE from 'three';
import {BODY_REFERENCE_FRAME, DEFAULT_BODY_PARAMETERS, normalizeBodyParameters} from '../body-parameters.js';
import {ARM, DIGIT, FINGERS, HEAD, LANDMARKS as L, SHOULDER, THUMB, TRUNK} from './profiles.js';
import {sculptFace} from './face.js';
import {createCurve} from './spline.js';
import {add, sub, scale, mix, length, normalize, cross, smooth, hermite,
  createBuilder, holeLoop} from './mesh.js';
import {createSdfHandGeometry, fingers as sdfFingerLandmarks, nails as createSdfNails, rx as sdfWristRadiusX, rz as sdfWristRadiusZ} from './sdf-hand.js';

const TAU = Math.PI * 2;
export const COLUMNS = 168;              // matches the existing torso
const HOLE_COLUMNS = 26, HOLE_ROWS = 10; // loop = 72 = 8 * 8 + 2 * 4
const FINGER_SEGMENTS = 8, WEB_SEGMENTS = 4;
const FINGER_ROWS = 18;
const FLANK_GAP = 0.002, FLANK_SOFTNESS = 0.006; // H
const DELTOID_STATION = ARM[4][0];      // H; proximal section with a stable shoulder contour
const SHOULDER_END = 0.42 * L.elbow;      // H; carry the rounded cap into the proximal arm
const MAX_SHOULDER_MUSCLE = 1.5;
const CLAVICLE_RELIEF_PEAK = 0.0021;      // H; measured anterior clavicle sweep
const ACROMION_RELIEF_PEAK = 0.0030;      // H; small lateral shoulder-roof fullness
const SCAPULAR_BLADE_PEAK = 0.0018;       // H; broad posterior fullness
const SCAPULAR_SPINE_PEAK = 0.0014;       // H; subtle ridge beneath the trapezius
const TRAPEZIUS_RELIEF_PEAK = 0.0022;     // H; blended neck-to-acromion transition
const FAIR_RINGS = 9, FAIR_ITERATIONS = 220, FAIR_STEP = 0.30;

// Scene floor is FOOT_BASELINE - 4. Stature and depth alignment were fitted by
// matching reference hip and waist sections to the existing body (4.82 units/m).
export const DEFAULT_FLOOR_Z = BODY_REFERENCE_FRAME.floorZ;
export const DEFAULT_STATURE = BODY_REFERENCE_FRAME.stature;
const DEPTH_OFFSET = -0.026;             // H; used when there is no seam
export const DEFAULT_ABDUCTION = 12;     // degrees; the reference A-pose is ~43
export const SEAM_RANGE = Object.freeze([0.60, 0.68]);

const trunk = createCurve(TRUNK);
const arm = createCurve(ARM);
const shoulderSurface = createCurve(SHOULDER);
const digit = createCurve(DIGIT);

/** Radius of an asymmetric superellipse along a direction (cos, sin). */
function smoothBetween(a, b, value) {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Directional radial scale for lateral width and front/back depth controls. */
function ellipseScale(c, s, width, depth) {
  return 1 / Math.sqrt(c * c / (width * width) + s * s / (depth * depth));
}

/** Radius of an asymmetric superellipse along a direction (cos, sin). */
function polarRadius(c, s, a, front, back, n) {
  const b = s >= 0 ? front : back;
  return Math.pow(Math.pow(Math.abs(c) / a, n) + Math.pow(Math.abs(s) / b, n), -1 / n);
}

/**
 * Trunk section point from the measured radial profile; angle 0 faces front,
 * positive turns toward +X. Catmull-Rom between the 7.5-degree samples,
 * mirrored at the front and back so the midline stays smooth.
 */
function trunkPoint(f, angle, H, parameters = DEFAULT_BODY_PARAMETERS) {
  const last = TRUNK[0].length - 3;
  const position = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) / Math.PI * last;
  const i = Math.min(last - 1, Math.floor(position)), t = position - i, t2 = t * t, t3 = t2 * t;
  const sample = k => trunk(f, 2 + (k < 0 ? -k : k > last ? 2 * last - k : k));
  const [a, b, c, d] = [i - 1, i, i + 1, i + 2].map(sample);
  const r = H * 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (3 * b - a - 3 * c + d) * t3);
  const waist = smoothBetween(0.60, 0.66, f) * (1 - smoothBetween(0.70, 0.75, f));
  const chest = smoothBetween(BUST.fadeIn[0], BUST.fadeIn[1], f)
    * (1 - smoothBetween(BUST.fadeOut[0], BUST.fadeOut[1], f));
  const shoulder = smoothBetween(L.armpit, L.shoulderJoint, f);
  const neck = smoothBetween(L.shoulderTop, L.neckTop, f);
  const width = parameters.torsoWidth
    * (1 + (parameters.waistWidth - 1) * waist)
    * (1 + (parameters.chestWidth - 1) * chest)
    * (1 + (parameters.shoulderWidth - 1) * shoulder)
    * (1 + (parameters.neckWidth - 1) * neck);
  const depth = parameters.torsoDepth
    * (1 + (parameters.chestDepth - 1) * chest)
    * (1 + (parameters.neckDepth - 1) * neck);
  return [r * Math.sin(angle) * width,
    trunk(f, 1) * H + r * Math.cos(angle) * depth, 0];
}

// Bust correction, fitted to the front surface of a reference scan (left and
// right averaged, relative to the sternum). The radius table samples every 15
// degrees, too coarse to carry this shape. Lengths are fractions of stature.
const BUST = Object.freeze({
  depth: 0.01143, x: 0.05653, f: 0.7377,
  lateral: 0.03141, medial: 0.02827, upper: 0.03769, lower: 0.02827, // half-widths at half depth
  midline: 0.03141, fadeIn: [0.6941, 0.7192], fadeOut: [0.7726, 0.7977]
});

// Small forward landmark at each bust apex. Its width is close to the mesh spacing.
const NIPPLE = Object.freeze({height: 0.0025, halfWidth: 0.0038, x: 0.05025, f: 0.7312});

function nipple(x, f) {
  const d2 = (Math.abs(x) - NIPPLE.x) ** 2 + (f - NIPPLE.f) ** 2;
  return NIPPLE.height * Math.exp(-Math.LN2 * d2 / NIPPLE.halfWidth ** 2);
}

/** Forward offset (H) at lateral position x (H), height f and section angle. */
function bust(x, f, angle) {
  const height = smooth((f - BUST.fadeIn[0]) / (BUST.fadeIn[1] - BUST.fadeIn[0]))
    * smooth((BUST.fadeOut[1] - f) / (BUST.fadeOut[1] - BUST.fadeOut[0]));
  const facing = smooth((Math.cos(angle) - 0.2) / 0.5); // front of the trunk only
  if (height === 0 || facing === 0) return 0;
  const df = f - BUST.f;
  const sum = [x, -x].reduce((total, side) => {
    const dx = side - BUST.x;
    return total + Math.exp(-Math.LN2 * ((dx / (dx > 0 ? BUST.lateral : BUST.medial)) ** 2
      + (df / (df > 0 ? BUST.upper : BUST.lower)) ** 2));
  }, 0);
  return BUST.depth * sum * smooth(Math.abs(x) / BUST.midline) * height * facing;
}

/** Clavicle sweep interpolated between the reference's clavicle and AC landmarks. */
function clavicleRelief(x, f, angle) {
  const lateral = Math.abs(x);
  const span = Math.max(1e-5, L.acromionX - L.clavicleX);
  const t = Math.max(0, Math.min(1, (lateral - L.clavicleX) / span));
  const start = smooth((lateral - (L.clavicleX - 0.008)) / 0.014);
  const end = 1 - smooth((lateral - (L.acromionX + 0.014)) / 0.016);
  if (start * end < 1e-5) return 0;
  const centre = L.clavicle + (L.acromion - L.clavicle) * t
    + 0.0010 * Math.sin(Math.PI * t);
  const ridge = Math.exp(-(((f - centre) / 0.0042) ** 2));
  const anterior = smooth((Math.cos(angle) - 0.05) / 0.65);
  return CLAVICLE_RELIEF_PEAK * start * end * ridge * anterior;
}

/** Lateral acromial roof blending into the measured deltoid cap. */
function acromionRelief(x, f, angle) {
  const lateral = Math.abs(x);
  const sideFacing = smooth((Math.abs(Math.sin(angle)) - 0.42) / 0.42);
  const across = Math.exp(-(((lateral - (L.acromionX + 0.004)) / 0.020) ** 2));
  const height = Math.exp(-(((f - (L.acromion + 0.002)) / 0.012) ** 2));
  return ACROMION_RELIEF_PEAK * sideFacing * across * height;
}

/** Posterior trapezius sweep from the neck base toward the acromion. */
function trapeziusRelief(x, f, angle) {
  const lateral = Math.abs(x);
  const posterior = smooth((-Math.cos(angle) - 0.08) / 0.62);
  const envelope = smooth((lateral - 0.010) / 0.018)
    * (1 - smooth((lateral - (L.shoulderJointX + 0.012)) / 0.020));
  if (posterior * envelope < 1e-5) return 0;
  const t = Math.max(0, Math.min(1,
    (lateral - 0.012) / Math.max(1e-5, L.shoulderJointX - 0.012)));
  const centre = L.neckTop - (L.neckTop - L.acromion) * t;
  const width = 0.012 + 0.004 * t;
  return TRAPEZIUS_RELIEF_PEAK * posterior * envelope
    * Math.exp(-(((f - centre) / width) ** 2));
}

/** Broad scapular blade and a low spine ridge under the posterior surface. */
function scapularRelief(x, f, angle) {
  const lateral = Math.abs(x);
  const posterior = smooth((-Math.cos(angle) - 0.10) / 0.65);
  if (posterior === 0) return 0;
  const envelope = smooth((lateral - 0.012) / 0.018)
    * (1 - smooth((lateral - 0.103) / 0.022));
  const dx = (lateral - 0.058) / 0.043;
  const dz = (f - 0.779) / 0.044;
  const blade = Math.exp(-(dx ** 4 + dz ** 4));
  const spineEnvelope = smooth((lateral - 0.012) / 0.018)
    * (1 - smooth((lateral - 0.102) / 0.020));
  const spineHeight = 0.791 + 0.014 * smooth((lateral - 0.020) / 0.078);
  const spine = Math.exp(-(((f - spineHeight) / 0.0042) ** 2));
  return posterior * (SCAPULAR_BLADE_PEAK * envelope * blade
    + SCAPULAR_SPINE_PEAK * spineEnvelope * spine);
}

function trunkHeights(f0) {
  const span = (a, b, n) => Array.from({length: n}, (_, i) => a + (b - a) * i / n);
  const lower = Math.ceil((L.armpit - f0) / 0.0035);
  return [...span(f0, L.armpit, lower), ...span(L.armpit, L.shoulderTop, HOLE_ROWS),
    ...span(L.shoulderTop, L.neckTop, 30), L.neckTop];
}

/**
 * The reference was measured with its arms out (~43 degrees). Lowering them
 * presses the flank, so ease the trunk's side inward below the armpit.
 */
function besideArm(x, f, H, abduction, parameters) {
  const weight = smooth((L.armpit + 0.02 - f) / 0.02);
  if (weight === 0) return x;
  const alpha = abduction * Math.PI / 180;
  const s = Math.max(ARM[0][0], (L.shoulderJoint - f) / Math.cos(alpha));
  const limit = (L.shoulderJointX + s * Math.sin(alpha)
    - arm(s, 1) * parameters.armWidth / Math.cos(alpha) - FLANK_GAP) * H;
  const knee = limit - FLANK_SOFTNESS * H, size = Math.abs(x);
  if (size <= knee) return x;
  const eased = limit - FLANK_SOFTNESS * H * Math.exp(-(size - knee) / (FLANK_SOFTNESS * H));
  return Math.sign(x) * (size + (eased - size) * weight);
}

function buildTrunk(mesh, {H, floorZ, offsetY, seam, abduction, shoulderRelief, bodyParameters}) {
  const f0 = seam ? (seam.z - floorZ) / H : 0.62;
  if (f0 < SEAM_RANGE[0] - 1e-5 || f0 > SEAM_RANGE[1] + 1e-5) {
    throw new Error('Seam is at ' + f0.toFixed(3) + ' H; supported range is '
      + SEAM_RANGE.join('-') + '. Check the stature and floorZ options.');
  }
  const uniform = Array.from({length: COLUMNS}, (_, c) => -Math.PI + TAU * c / COLUMNS);
  const seamAngles = seam
    ? seam.points.map((p, c) => {
      const a = Math.atan2(p[0], p[1] - offsetY - trunk(f0, 1) * H);
      return c === 0 && a > 0 ? a - TAU : a;
    })
    : uniform;
  const heights = trunkHeights(f0);
  const blendEnd = Math.min(f0 + 0.06, L.armpit - 0.004);
  const span = blendEnd - f0;
  const rows = heights.map((f, row) => {
    const t = (f - f0) / span;
    return uniform.map((angle, c) => {
      if (seam && row === 0) return mesh.vertex([...seam.points[c]]);
      const a = seamAngles[c] + (angle - seamAngles[c]) * smooth(t);
      const p = trunkPoint(f, a, H, bodyParameters);
      p[1] += offsetY;
      p[0] = besideArm(p[0], f, H, abduction, bodyParameters);
      p[2] = floorZ + f * H;
      if (seam && t < 1) {
        // Hermite correction: matches the seam position and dP/dz, vanishes C1.
        const base = trunkPoint(f0, seamAngles[c], H, bodyParameters);
        const ahead = trunkPoint(f0 + 1e-5, seamAngles[c], H, bodyParameters);
        const t2 = t * t, t3 = t2 * t;
        for (let k = 0; k < 2; k++) {
          const delta = seam.points[c][k] - base[k] - (k ? offsetY : 0);
          const slope = seam.slopes[c][k] * H - (ahead[k] - base[k]) / 1e-5;
          p[k] += delta * (2 * t3 - 3 * t2 + 1) + slope * span * (t3 - 2 * t2 + t);
        }
      }
      const xH = p[0] / H;
      p[0] += Math.sign(p[0]) * shoulderRelief * acromionRelief(xH, f, a) * H;
      p[1] += (bodyParameters.chestDepth * (bust(xH, f, a)
        + (Math.cos(a) > 0 ? nipple(xH, f) : 0))
        + shoulderRelief * clavicleRelief(xH, f, a)
        - shoulderRelief * (scapularRelief(xH, f, a) + trapeziusRelief(xH, f, a))) * H;
      return mesh.vertex(p);
    });
  });

  const holeRow = heights.findIndex(f => Math.abs(f - L.armpit) < 1e-9);
  const holeStart = side => COLUMNS / 2 + side * COLUMNS / 4 - HOLE_COLUMNS / 2;
  const inHole = (r, c) => r >= holeRow && r < holeRow + HOLE_ROWS
    && [-1, 1].some(side => c >= holeStart(side) && c < holeStart(side) + HOLE_COLUMNS);
  for (let r = 0; r + 1 < rows.length; r++) {
    for (let c = 0; c < COLUMNS; c++) {
      const d = (c + 1) % COLUMNS;
      if (inHole(r, c)) continue;
      // Columns advance clockwise seen from above, hence the column-first order.
      mesh.faces.push([rows[r][c], rows[r + 1][d], rows[r][d]], [rows[r][c], rows[r + 1][c], rows[r + 1][d]]);
    }
  }
  const hole = side => {
    const set = new Set();
    for (let r = holeRow; r <= holeRow + HOLE_ROWS; r++) {
      for (let c = 0; c <= HOLE_COLUMNS; c++) {
        if (r === holeRow || r === holeRow + HOLE_ROWS || c === 0 || c === HOLE_COLUMNS) {
          set.add(rows[r][holeStart(side) + c]);
        }
      }
    }
    return set;
  };
  const mirror = new Map();
  rows.forEach(row => row.forEach((v, c) => mirror.set(v, row[(COLUMNS - c) % COLUMNS])));
  return {rows, hole, mirror, f0};
}

/** Right arm, hand and digits (+X); the left side is mirrored afterwards. */
function buildArm(mesh, hole, {H, floorZ, offsetY, abduction, shoulderMuscle, bodyParameters}) {
  const alpha = abduction * Math.PI / 180;
  const axis = [Math.sin(alpha), 0, -Math.cos(alpha)];
  const out = [Math.cos(alpha), 0, Math.sin(alpha)];
  const front = [0, 1, 0];
  // The source GLB is an approximately 43-degree A-pose. Apply the proximal
  // lateral clearance only as the arm is lowered toward DDD's 12-degree rest pose.
  const shoulderPoseTrim = 0.12 * (1 - smooth((abduction - 12) / (43 - 12)));
  const origin = [L.shoulderJointX * H * bodyParameters.shoulderWidth,
    offsetY + L.shoulderJointDepth * H, floorZ + L.shoulderJoint * H];
  const at = (s, x, y) => add(add(add(origin, scale(axis, s * H)), scale(out, x)), scale(front, y));

  // A section is cached because every vertex in one loft ring uses the same s.
  // The measured profile stores a centre offset plus a full 72-angle contour.
  let cachedS = NaN, cachedShoulderSection = null;
  const shoulderSectionAt = s => {
    const first = SHOULDER[0][0], last = SHOULDER.at(-1)[0], fade = 0.010;
    if (s < first || s > last + fade) return null;
    if (cachedS !== s) {
      const sample = Math.min(s, last);
      cachedShoulderSection = {
        centreX: shoulderSurface(sample, 1),
        centreY: shoulderSurface(sample, 2),
        radii: Array.from({length: 72}, (_, i) => shoulderSurface(sample, i + 3)),
        blend: smooth((s - first) / 0.006) * (1 - smooth((s - last) / fade))
      };
      cachedS = s;
    }
    return cachedShoulderSection;
  };

  let loop = holeLoop(mesh.faces, hole);
  const K = loop.length;
  if (K !== 2 * (HOLE_COLUMNS + HOLE_ROWS)) throw new Error('Unexpected arm opening size ' + K + '.');
  const mid = loop.reduce((m, v) => add(m, scale(mesh.points[v], 1 / K)), [0, 0, 0]);
  const holeAngle = v => Math.atan2(mesh.points[v][1] - mid[1], mesh.points[v][2] - mid[2]);
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const start = 80 * Math.PI / 180;
  const uniform = Array.from({length: K}, (_, j) => start - TAU * j / K);
  const distance = i => Math.abs(wrap(holeAngle(loop[i]) - start));
  const first = loop.reduce((best, _, i) => distance(i) < distance(best) ? i : best, 0);
  loop = loop.slice(first).concat(loop.slice(0, first));
  const fromHole = loop.map((v, j) => uniform[j] + wrap(holeAngle(v) - uniform[j]));

  // Knuckle-row angles: evenly spaced along the flat faces so digits get equal width.
  const end = ARM.at(-1);
  const across = 4 * FINGER_SEGMENTS;
  const half = end[2] * 0.97;
  const thick = y => end[1] * Math.pow(1 - Math.pow(Math.abs(y) / end[2], end[4]), 1 / end[4]);
  const knuckle = Array.from({length: K}, (_, j) => {
    const dorsal = j <= across;
    const palmar = j >= across + WEB_SEGMENTS && j <= 2 * across + WEB_SEGMENTS;
    if (dorsal || palmar) {
      const p = dorsal ? j : 2 * across + WEB_SEGMENTS - j;
      const y = half * (1 - 2 * p / across);
      const a = Math.atan2(y, dorsal ? thick(y) : -thick(y));
      return uniform[j] + wrap(a - uniform[j]);
    }
    const corner = Math.atan2(half, thick(half));
    const ulnar = j < across + WEB_SEGMENTS;
    const t = (j - (ulnar ? across : 2 * across + WEB_SEGMENTS)) / WEB_SEGMENTS;
    const a0 = ulnar ? -corner : Math.PI - corner;
    const a = a0 - t * (Math.PI - 2 * corner);
    return uniform[j] + wrap(a - uniform[j]);
  });

  const ring = (s, j) => {
    const shape = smooth((s - L.wrist + 0.06) / 0.08);
    let a = uniform[j] + (knuckle[j] - uniform[j]) * shape;
    a = fromHole[j] + (a - fromHole[j]) * smooth((s - 0.05) / 0.08);
    const c = Math.cos(a), n = Math.sin(a);
    // Preserve the measured wrist rim used by the independent SDF hand. Arm
    // proportion changes fade out before the palm/wrist attachment boundary.
    const armShape = 1 - smoothBetween(L.wrist - 0.06, L.wrist + 0.008, s);
    const radialWidth = 1 + (bodyParameters.armWidth - 1) * armShape;
    const radialDepth = 1 + (bodyParameters.armDepth - 1) * armShape;
    const radiusScale = ellipseScale(c, n, radialWidth, radialDepth);
    const baseRadius = polarRadius(c, n, arm(s, 1), arm(s, 2), arm(s, 3), arm(s, 4)) * radiusScale;
    const measured = shoulderSectionAt(s);
    const lateralTrim = 1 - shoulderPoseTrim * (1 - smooth((s - 0.05) / 0.06));
    if (!measured || measured.blend <= 0) return at(s, baseRadius * c * lateralTrim * H, baseRadius * n * H);

    // Interpolate the actual 72-angle GLB contour, rather than fitting an ellipse.
    // Profile angle 0 is lateral, 90 anterior, 180 medial and 270 posterior.
    const anglePosition = ((a % TAU) + TAU) % TAU * 72 / TAU;
    const angleIndex = Math.floor(anglePosition), angleT = anglePosition - angleIndex;
    const r0 = measured.radii[angleIndex];
    const r1 = measured.radii[(angleIndex + 1) % 72];
    const targetRadius = (r0 + (r1 - r0) * angleT) * radiusScale;
    const blend = shoulderMuscle * measured.blend;
    const radius = baseRadius + (targetRadius - baseRadius) * blend;
    const centreX = measured.centreX * blend * radialWidth;
    const centreY = measured.centreY * blend * radialDepth;
    return at(s, centreX * H + radius * c * lateralTrim * H,
      centreY * H + radius * n * H);
  };

  // Shoulder: Hermite from the trunk surface into the first free arm ring.
  const onLoop = new Set(loop);
  const continuation = loop.map(v => {
    let sum = [0, 0, 0];
    for (const face of mesh.faces) {
      if (!face.includes(v)) continue;
      for (const n of face) if (!onLoop.has(n)) sum = add(sum, normalize(sub(mesh.points[v], mesh.points[n])));
    }
    return normalize(sum);
  });
  const s1 = SHOULDER_END;
  const shoulder = loop.map((v, j) => {
    const p0 = mesh.points[v], p1 = ring(s1, j);
    const chord = length(sub(p1, p0));
    const top = smooth(0.5 + 0.8 * Math.cos(fromHole[j]));
    // The armpit is a crease: its lower edge leaves sideways, not along the trunk.
    const leave = normalize(mix(normalize(sub(p1, p0)), continuation[j], 0.5 * (0.24 + 0.58 * top)));
    const arrive = normalize(sub(ring(s1 + 1e-4, j), p1));
    const direct = t => hermite(p0, scale(leave, 0.30 * chord), p1, scale(arrive, chord), t);
    // Upper and outer paths pass through the GLB-calibrated shoulder section.
    const weight = smooth((Math.cos(fromHole[j]) + 0.12) / 1.12);
    if (weight === 0) return direct;
    const cap = ring(DELTOID_STATION, j);
    const first = length(sub(cap, p0)), second = length(sub(p1, cap));
    const split = first / (first + second);
    const through = normalize(sub(p1, p0));
    const outward = normalize(mix(through, [1, 0, 0], 0.20 * weight));
    return t => {
      const domed = t < split
        ? hermite(p0, scale(normalize(mix(leave, [1, 0, 0], 0.28 * weight)), first),
          cap, scale(outward, first), t / split)
        : hermite(cap, scale(outward, second), p1, scale(arrive, second), (t - split) / (1 - split));
      return mix(direct(t), domed, weight);
    };
  });
  const shoulderRows = 28;
  let rows = mesh.loft(loop, shoulderRows, (r, j) => shoulder[j](r / shoulderRows));

  fair(mesh, rows.slice(0, 1).flat(), rows.slice(1, -1).flat());

  // End the parametric forearm at the wrist. The reference SDF hand has a
  // short proximal cuff that overlaps this cap from the hand side, hiding it.
  const palmStart = L.wrist + 0.008, palmEnd = L.knuckle - 0.014;
  const armRows = 50;
  rows = mesh.loft(rows.at(-1), armRows, (r, j) => ring(s1 + (palmStart - s1) * r / armRows, j));
  const wristLoop = rows.at(-1).slice();
  const legacyHandFaceStart = mesh.faces.length;
  const legacyHandPointStart = mesh.points.length;

  // Temporarily build the former hand only to recover the DDD landmark
  // positions used to register the reference SDF surface. Its faces/vertices
  // are discarded below; it is never part of the rendered upper-body mesh.
  const thumbRows = 6, thumbFirst = K - 6;
  const palm = mesh.loft(rows.at(-1), thumbRows,
    (r, j) => ring(palmStart + (palmEnd - palmStart) * r / thumbRows, j),
    (r, j) => j < thumbFirst);
  const thumbHole = new Set();
  for (let r = 0; r <= thumbRows; r++) {
    for (let j = thumbFirst; j <= K; j++) {
      if (r === 0 || r === thumbRows || j === thumbFirst || j === K) thumbHole.add(palm[r][j % K]);
    }
  }
  const distal = mesh.loft(palm.at(-1), 5, (r, j) => ring(palmEnd + (L.knuckle - palmEnd) * r / 5, j)).at(-1);
  const thumbLoop = holeLoop(mesh.faces, thumbHole);

  // Split the knuckle row into four loops; neighbours share a web edge.
  const webs = [];
  for (let i = 0; i <= 4; i++) {
    // Each web path runs from the dorsal face (index a) to the palmar face (index b).
    const a = i * FINGER_SEGMENTS, b = 2 * across + WEB_SEGMENTS - a;
    const path = [distal[a]];
    for (let k = 1; k < WEB_SEGMENTS; k++) {
      if (i === 4) path.push(distal[a + k]);              // ulnar edge of the hand
      else if (i === 0) path.push(distal[K - k]);         // radial edge of the hand
      else path.push(mesh.vertex(mix(mesh.points[distal[a]], mesh.points[distal[b]], k / WEB_SEGMENTS)));
    }
    path.push(distal[b % K]);
    webs.push(path);
  }
  const digits = [];
  const slot = 2 * half / FINGERS.length;      // knuckle width per finger
  FINGERS.forEach((finger, i) => {
    const a = i * FINGER_SEGMENTS, b = 2 * across + WEB_SEGMENTS - a - FINGER_SEGMENTS;
    const base = [
      ...distal.slice(a, a + FINGER_SEGMENTS),
      ...webs[i + 1].slice(0, -1),
      ...distal.slice(b, b + FINGER_SEGMENTS),
      ...webs[i].slice(1).reverse()
    ];
    const center = base.reduce((m, v) => add(m, scale(mesh.points[v], 1 / base.length)), [0, 0, 0]);
    const spread = (1.5 - i) * 0.035;
    const direction = normalize(add(axis, scale(front, spread)));
    digits.push({name: finger.name, ...buildDigit(mesh, base, {
      center, direction, length: finger.length * H,
      radius: Math.min(finger.radius, 0.46 * slot) * H,
      curl: scale(out, -0.10 * finger.length * H), lead: 0.16
    })});
  });

  const center = thumbLoop.reduce((m, v) => add(m, scale(mesh.points[v], 1 / thumbLoop.length)), [0, 0, 0]);
  const direction = normalize(add(add(scale(axis, 0.78), scale(front, 0.58)), scale(out, -0.22)));
  digits.push({name: 'thumb', ...buildDigit(mesh, thumbLoop, {
    center, direction, length: THUMB.length * H, radius: Math.min(THUMB.radius, 0.0075) * H,
    curl: scale(out, -0.05 * THUMB.length * H), lead: 0.3
  })});

  // Remove all legacy palm/finger faces and temporary vertices, then close
  // the forearm boundary. This prevents two independently rendered hands from
  // occupying the same space while keeping the parametric body manifold.
  mesh.faces.splice(legacyHandFaceStart);
  mesh.points.splice(legacyHandPointStart);
  // Cap through a hair-thin rim. Its area is tiny, so the flat cap no longer
  // bends the normals of the forearm's last ring into a dark groove.
  const capCentre = at(palmStart, 0, 0);
  const rim = mesh.loft(wristLoop, 1, (r, j) => mix(mesh.points[wristLoop[j]], capCentre, 0.004)).at(-1);
  mesh.close(rim, capCentre);
  const wrist = at(palmStart, 0, 0);
  const wristBoundary = wristLoop.map(v => mesh.points[v].slice());
  return {origin, axis, out, front, digits, elbow: at(L.elbow, 0, 0), wrist, wristBoundary,
    shoulderEnd: s1, deltoidStation: DELTOID_STATION, shoulderPoseTrim};
}

/**
 * Bi-Laplacian fairing of the shoulder: relaxes the lofted rows and a band of
 * trunk around the opening so curvature flows across the junction. Vertices
 * outside the region, including the lower seam and neck ring, stay fixed.
 */
function fair(mesh, loop, lofted) {
  const neighbors = new Map();
  for (const face of mesh.faces) {
    for (const a of face) {
      if (!neighbors.has(a)) neighbors.set(a, new Set());
      for (const b of face) if (b !== a) neighbors.get(a).add(b);
    }
  }
  const free = new Set([...loop, ...lofted]);
  let front = loop;
  for (let ring = 0; ring < FAIR_RINGS; ring++) {
    front = front.flatMap(v => [...neighbors.get(v)]).filter(v => !free.has(v) && free.add(v));
  }
  const support = new Set([...free].flatMap(v => [v, ...neighbors.get(v)]));
  // Flat arrays: this loop runs millions of times, and a small array per sum is slow.
  const points = new Float64Array(mesh.points.length * 3);
  mesh.points.forEach((p, v) => points.set(p, v * 3));
  const laplacian = new Float64Array(points.length);
  const indexed = set => [...set].map(v => ({v, around: Int32Array.from(neighbors.get(v))}));
  const sums = indexed(support), moved = indexed(free);
  for (let iteration = 0; iteration < FAIR_ITERATIONS; iteration++) {
    for (const {v, around} of sums) {
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let i = 0; i < around.length; i++) sum += points[around[i] * 3 + k];
        laplacian[v * 3 + k] = sum * (1 / around.length) - points[v * 3 + k];
      }
    }
    for (const {v, around} of moved) {
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let i = 0; i < around.length; i++) sum += laplacian[around[i] * 3 + k];
        points[v * 3 + k] += (sum * (1 / around.length) - laplacian[v * 3 + k]) * -FAIR_STEP;
      }
    }
  }
  for (const v of free) mesh.points[v] = [points[v * 3], points[v * 3 + 1], points[v * 3 + 2]];
}

/** Loft a finger or thumb from a base loop to a rounded tip. */
function buildDigit(mesh, base, {center, direction, length: size, radius, curl, lead}) {
  const K = base.length;
  const side = normalize(cross(direction, [0, 1, 0]));      // thickness axis
  const broad = normalize(cross(side, direction));          // width axis
  const e1 = side[0] >= 0 ? side : scale(side, -1);
  const e2 = broad[1] >= 0 ? broad : scale(broad, -1);
  const angleOf = v => {
    const d = sub(mesh.points[v], center);
    return Math.atan2(d[0] * e2[0] + d[1] * e2[1] + d[2] * e2[2], d[0] * e1[0] + d[1] * e1[1] + d[2] * e1[2]);
  };
  // Even angular spacing in loop order, phased to best fit the base loop.
  const raw = base.map(angleOf);
  let sx = 0, sy = 0;
  raw.forEach((a, j) => { const d = a + TAU * j / K; sx += Math.cos(d); sy += Math.sin(d); });
  const phase = Math.atan2(sy, sx);
  const axisAt = t => add(add(center, scale(direction, size * t)), scale(curl, t * t));
  const ring = (t, j) => {
    const a = phase - TAU * j / K;
    const cap = t > 0.86 ? Math.sqrt(Math.max(0.09, 1 - ((t - 0.86) / 0.155) ** 2)) : 1;

    // Give each phalanx a readable soft-tissue silhouette instead of one
    // uniformly tapered tube: fuller PIP/DIP knuckles, shallow flexion
    // grooves on either side, and a slightly flatter palmar pad.
    const bump = (at, width) => Math.exp(-(((t - at) / width) ** 2));
    const jointVolume = 1
      + 0.105 * bump(0.36, 0.060)
      + 0.082 * bump(0.70, 0.052)
      - 0.030 * bump(0.275, 0.024)
      - 0.026 * bump(0.625, 0.022);
    const crossSection = 1 + 0.022 * Math.sin(a) - 0.012 * Math.cos(2 * a);
    const r = radius * digit(t, 1) * jointVolume * crossSection * cap;
    return add(axisAt(t), add(scale(e1, r * Math.cos(a)), scale(e2, r * Math.sin(a))));
  };
  const parameter = r => lead + (1 - lead) * (r - 4) / (FINGER_ROWS - 4);
  const rows = mesh.loft(base, FINGER_ROWS, (r, j) => {
    if (r >= 4) return ring(parameter(r), j);
    const p0 = mesh.points[base[j]], p1 = ring(lead, j);
    const reach = scale(direction, length(sub(p1, p0)));
    return hermite(p0, reach, p1, reach, r / 4);
  });
  const tipVertex = mesh.points.length;
  mesh.close(rows.at(-1), axisAt(1.015));
  const vertexRows = rows.slice(1).map((row, index) => {
    const r = index + 1;
    return {t: r < 4 ? lead * r / 4 : parameter(r), vertices: row.slice()};
  });
  vertexRows.push({t: 1.015, vertices: [tipVertex]});
  return {
    baseCenter: center,
    tip: axisAt(1.015),
    joints: [0, 0.36, 0.70, 1].map(axisAt),
    hingeAxis: side,
    vertexRows
  };
}

/** Append the mirror image (-X) of everything built after the trunk. */
function mirrorArm(mesh, trunkMirror, firstPoint, firstFace) {
  const map = new Map(trunkMirror);
  const count = mesh.points.length;
  for (let v = firstPoint; v < count; v++) {
    const p = mesh.points[v];
    map.set(v, mesh.vertex([-p[0], p[1], p[2]]));
  }
  const faces = mesh.faces.length;
  for (let i = firstFace; i < faces; i++) {
    const [a, b, c] = mesh.faces[i];
    mesh.faces.push([map.get(a), map.get(c), map.get(b)]);
  }
  return map;
}

/**
 * @param options.seam  optional {points: [168 x [x,y,z]], slopes: [168 x [dx/dz, dy/dz]], z}
 * @param options.stature, options.floorZ  scene units
 * @param options.abductionDegrees  arm angle away from vertical
 * @param options.shoulderMuscle  GLB shoulder-section blend, 0..1.5 (default 1)
 * @param options.shoulderRelief  clavicle/scapula surface relief, 0..1.5 (default 1)
 */
export function createUpperBodyGeometry({
  THREE: Three = THREE, seam = null, stature = DEFAULT_STATURE, floorZ = DEFAULT_FLOOR_Z,
  abductionDegrees = DEFAULT_ABDUCTION, shoulderMuscle = 1, shoulderRelief = 1,
  bodyParameters = DEFAULT_BODY_PARAMETERS
} = {}) {
  if (!Number.isFinite(shoulderMuscle) || shoulderMuscle < 0 || shoulderMuscle > MAX_SHOULDER_MUSCLE) {
    throw new RangeError('shoulderMuscle must be between 0 and ' + MAX_SHOULDER_MUSCLE + '.');
  }
  if (!Number.isFinite(shoulderRelief) || shoulderRelief < 0 || shoulderRelief > 1.5) {
    throw new RangeError('shoulderRelief must be between 0 and 1.5.');
  }
  const parameters = normalizeBodyParameters(bodyParameters);
  // Align the reference depth axis with the seam midline when there is one.
  const offsetY = seam
    ? (Math.max(...seam.points.map(p => p[1])) + Math.min(...seam.points.map(p => p[1]))) / 2
      - trunk((seam.z - floorZ) / stature, 1) * stature
    : DEPTH_OFFSET * stature;
  const frame = {
    H: stature, floorZ, offsetY, seam, abduction: abductionDegrees,
    shoulderMuscle, shoulderRelief, bodyParameters: parameters
  };
  const mesh = createBuilder();
  const {rows, hole, mirror, f0} = buildTrunk(mesh, frame);
  const firstPoint = mesh.points.length, firstFace = mesh.faces.length;
  const unfaired = mesh.points.slice(0, firstPoint);
  const right = buildArm(mesh, hole(1), frame);
  // Fairing also relaxed trunk vertices around the right opening. Mirror those
  // displacements (not positions) so an asymmetric seam blend is preserved.
  unfaired.forEach((before, v) => {
    const delta = sub(mesh.points[v], before);
    if (!delta.some(d => d !== 0)) return;
    const other = mirror.get(v);
    mesh.points[other] = add(mesh.points[other], [-delta[0], delta[1], delta[2]]);
  });
  mirrorArm(mesh, mirror, firstPoint, firstFace);

  // Compact away the unused hole interiors; the seam ring stays at indices 0..167.
  const remap = new Int32Array(mesh.points.length).fill(-1);
  const positions = [];
  for (const face of mesh.faces) for (const v of face) remap[v] = 0;
  mesh.points.forEach((p, v) => {
    if (remap[v] === 0) { remap[v] = positions.length / 3; positions.push(...p); }
  });
  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute(positions, 3));
  geometry.setIndex(mesh.faces.flatMap(face => face.map(v => remap[v])));
  geometry.computeVertexNormals();
  if (seam?.normals) {
    const normal = geometry.getAttribute('normal');
    seam.normals.forEach((n, c) => normal.setXYZ(c, ...n));
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'Parametric upper body';
  geometry.userData.bodySurface = {
    kind: 'upper-body', columns: COLUMNS, stature, floorZ, seamHeightH: f0,
    shoulderMuscle, shoulderRelief, bodyParameters: {...parameters},
    shoulderPoseTrim: right.shoulderPoseTrim,
    shoulderLoftEndH: right.shoulderEnd, deltoidStationH: right.deltoidStation,
    // Kept so that other arm angles can be generated with the same layout.
    seam,
    // Every vertex from here on belongs to an arm or hand.
    armStart: remap.slice(0, firstPoint).filter(v => v >= 0).length,
    neckRing: rows.at(-1).map(v => remap[v]),
    landmarks: {
      shoulderOrigin: right.origin, armAxis: right.axis, elbow: right.elbow, wrist: right.wrist,
      wristFrame: {axis: right.axis, out: right.out, front: right.front},
      wristBoundary: right.wristBoundary,
      armTermination: 'capped-at-wrist',
      handGeometry: 'separate-sdf',
      digits: right.digits.map(({name, baseCenter, tip, joints, hingeAxis}) => ({name, baseCenter, tip, joints, hingeAxis}))
    }
  };
  return geometry;
}

/** Read the top ring of the existing studio-space torso grid (169 x 101). */
export function readTorsoSeam(torso) {
  const {angularSegments: n, verticalSegments: rows} = torso.userData.bodySurface;
  if (n !== COLUMNS) throw new Error('Torso must have ' + COLUMNS + ' columns.');
  const p = torso.getAttribute('position'), normal = torso.getAttribute('normal');
  const top = c => rows * (n + 1) + c, below = c => (rows - 1) * (n + 1) + c;
  const read = (attribute, i) => [attribute.getX(i), attribute.getY(i), attribute.getZ(i)];
  const columns = Array.from({length: n}, (_, c) => c);
  return {
    z: p.getZ(top(0)),
    points: columns.map(c => read(p, top(c))),
    slopes: columns.map(c => {
      const dz = p.getZ(top(c)) - p.getZ(below(c));
      return [(p.getX(top(c)) - p.getX(below(c))) / dz, (p.getY(top(c)) - p.getY(below(c))) / dz];
    }),
    normals: columns.map(c => read(normal, top(c)))
  };
}

/** Flat cap closing the neck until a head surface exists. */
export function createNeckCapGeometry(upper, Three = THREE) {
  const p = upper.getAttribute('position');
  const ring = upper.userData.bodySurface.neckRing;
  const points = ring.map(i => [p.getX(i), p.getY(i), p.getZ(i)]);
  const center = points.reduce((m, q) => add(m, scale(q, 1 / points.length)), [0, 0, 0]);
  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute([...center, ...points.flat()], 3));
  geometry.setIndex(points.flatMap((_, i) => [0, (i + 1) % points.length + 1, i + 1]));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'Parametric neck cap';
  geometry.userData.bodySurface = {kind: 'neck-cap'};
  return geometry;
}

/**
 * Faceless head blockout lofted from the upper body's neck opening.
 * Studio coordinates are Z-up and +Y-forward. The copied base ring keeps
 * the head seated on the neck; the remaining rings shape the jaw, cheeks,
 * cranium, subtle ear relief and a small nose bridge/tip.
 */
/**
 * Head loft driven by measured horizontal contours from the reference mesh.
 * Each ring is sampled radially, rather than approximated by a hand-authored
 * ellipsoid. The centreline offset preserves the jaw's forward lean and the
 * posterior return through the upper cranium.
 */
export function createHeadGeometry(upper, Three = THREE, bodyParameters = DEFAULT_BODY_PARAMETERS) {
  const parameters = normalizeBodyParameters(bodyParameters);
  const attribute = upper.getAttribute('position');
  const ring = upper.userData.bodySurface.neckRing;
  const H = upper.userData.bodySurface.stature;
  if (!attribute || !ring || ring.length !== COLUMNS || !(H > 0)) {
    throw new Error('Head generation needs an upper body with a valid neck ring.');
  }
  if (!Array.isArray(HEAD) || HEAD.length < 12 || HEAD.some(row =>
      row.length !== 27 || !row.every(Number.isFinite) || row.slice(2).some(radius => radius <= 0))) {
    throw new Error('Head profile data is incomplete or invalid.');
  }

  const base = ring.map(i => [attribute.getX(i), attribute.getY(i), attribute.getZ(i)]);
  const baseZ = base.reduce((sum, point) => sum + point[2], 0) / base.length;
  const centerY = base.reduce((sum, point) => sum + point[1], 0) / base.length;
  const positions = base.flat();
  const rows = [Array.from({length: COLUMNS}, (_, i) => i)];
  const profiles = HEAD.map(row => ({
    height: row[0], centerOffset: row[1], radii: row.slice(2)
  }));
  const radiusAt = (profile, angle) => {
    const values = profile.radii;
    const position = Math.abs(angle) / Math.PI * (values.length - 1);
    const i = Math.min(values.length - 2, Math.floor(position));
    const t = position - i;
    return values[i] + (values[i + 1] - values[i]) * t;
  };

  for (const profile of profiles) {
    const row = [];
    for (let c = 0; c < COLUMNS; c++) {
      const angle = -Math.PI + TAU * c / COLUMNS;
      const lateral = Math.sin(angle), forward = Math.cos(angle);
      const radius = radiusAt(profile, angle);
      // Head-specific width/depth controls fade in above the neck junction so
      // the first head ring remains exactly coincident with the neck boundary.
      const headEnvelope = smoothBetween(0.004, 0.04, profile.height);
      const widthScale = 1 + (parameters.headWidth - 1) * headEnvelope;
      const depthScale = 1 + (parameters.headDepth - 1) * headEnvelope;
      // Eye sockets are not part of the convex silhouette; retain only a
      // small, controlled recess. Nose and ear projection come from the GLB.
      const eyeSocket = 0.0011 * Math.exp(-0.5 * ((Math.abs(angle) - 0.39) / 0.12) ** 2)
        * Math.exp(-0.5 * ((profile.height - 0.078) / 0.011) ** 2);
      const x = lateral * radius * H * widthScale;
      const y = centerY + (profile.centerOffset + forward * radius - eyeSocket) * H * depthScale;
      const z = baseZ + profile.height * H * parameters.headHeight;
      row.push(positions.length / 3);
      positions.push(x, y, z);
    }
    rows.push(row);
  }

  const indices = [];
  for (let r = 0; r + 1 < rows.length; r++) {
    for (let c = 0; c < COLUMNS; c++) {
      const d = (c + 1) % COLUMNS;
      const a = rows[r][c];
      indices.push(a, rows[r + 1][d], rows[r][d],
        a, rows[r + 1][c], rows[r + 1][d]);
    }
  }
  const crown = positions.length / 3;
  const topProfile = profiles.at(-1);
  positions.push(0, centerY + topProfile.centerOffset * H * parameters.headDepth,
    baseZ + 0.128 * H * parameters.headHeight);
  const top = rows.at(-1);
  for (let c = 0; c < COLUMNS; c++) {
    const d = (c + 1) % COLUMNS;
    indices.push(crown, top[d], top[c]);
  }

  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'Parametric head · measured radial loft';
  geometry.userData.bodySurface = {
    kind: 'head-reference-loft', stature: H, neckBaseZ: baseZ,
    bodyParameters: {...parameters},
    faceDirection: [0, 1, 0], radialSamples: 25,
    profileSource: 'reference-mesh outer hull with Laplacian smoothing',
    facialDetail: 'measured silhouette with subtle eye-socket relief'
  };
  return geometry;
}

const SDF_DIGIT_NAMES = ['index', 'middle', 'ring', 'little', 'thumb'];

function handDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function handUnit(v) {
  const size = Math.hypot(...v);
  if (!Number.isFinite(size) || size < 1e-10) throw new Error('SDF hand wrist frame is degenerate.');
  return v.map(value => value / size);
}

/**
 * The neck and head are separate meshes that share one ring of points. Give both
 * the same normals there, or the join shades as a hard dark line.
 */
export function blendNeckNormals(Three, upper, head) {
  const body = upper.getAttribute('normal'), top = head.getAttribute('normal');
  const a = new Three.Vector3(), b = new Three.Vector3();
  upper.userData.bodySurface.neckRing.forEach((i, column) => {
    a.fromBufferAttribute(body, i).add(b.fromBufferAttribute(top, column)).normalize();
    body.setXYZ(i, a.x, a.y, a.z);
    top.setXYZ(column, a.x, a.y, a.z);
  });
}

let bakedHand = null;

/** Use a hand loaded from assets/ in place of generating it. */
export function useBakedHand(geometry) {
  bakedHand = geometry;
}

/**
 * Register the SDF hand from its actual wrist opening, not a free affine fit.
 * The wrist boundary fixes transverse scale and orientation. Finger landmarks
 * only refine the longitudinal scale, so the fit cannot shear or tilt the hand.
 */
function fitSdfHandTransform(Three, landmarks, side) {
  if (!Array.isArray(landmarks?.digits) || landmarks.digits.length !== 5
      || !Array.isArray(landmarks.wrist) || !Array.isArray(landmarks.wristBoundary)
      || landmarks.wristBoundary.length < 8 || !landmarks.wristFrame) {
    throw new Error('Upper-body geometry is missing hand registration landmarks.');
  }

  const reflect = point => side === 'left' ? [-point[0], point[1], point[2]] : point.slice();
  const wrist = reflect(landmarks.wrist);
  const axis = handUnit(reflect(landmarks.wristFrame.axis));
  const out = handUnit(reflect(landmarks.wristFrame.out));
  const front = handUnit(reflect(landmarks.wristFrame.front));
  const boundary = landmarks.wristBoundary.map(reflect);

  // The SDF source uses X across the fingers, Y along the arm, and Z through
  // the hand. DDD's transverse frame uses front for finger spread and out for
  // hand thickness. The signed axes preserve the source hand's handedness.
  const acrossAxis = front.map(value => -value);
  const depthAxis = out;
  let frontRadius = 0, outRadius = 0;
  for (const point of boundary) {
    const delta = point.map((value, i) => value - wrist[i]);
    frontRadius = Math.max(frontRadius, Math.abs(handDot(delta, front)));
    outRadius = Math.max(outRadius, Math.abs(handDot(delta, out)));
  }
  const scaleX = frontRadius / sdfWristRadiusX(0.42);
  const scaleZ = outRadius / sdfWristRadiusZ(0.42);
  if (![scaleX, scaleZ].every(value => Number.isFinite(value) && value > 1e-8)) {
    throw new Error('SDF hand wrist boundary has invalid transverse dimensions.');
  }

  const source = [], target = [];
  let longitudinalNumerator = 0, longitudinalDenominator = 0;
  for (let i = 0; i < SDF_DIGIT_NAMES.length; i++) {
    const digit = landmarks.digits.find(item => item.name === SDF_DIGIT_NAMES[i]);
    const points = sdfFingerLandmarks[i];
    if (!digit || !Array.isArray(digit.joints) || digit.joints.length !== 4) {
      throw new Error('Missing DDD joint landmarks for ' + SDF_DIGIT_NAMES[i] + '.');
    }
    for (let j = 0; j < 4; j++) {
      const src = points[j + 1].slice(0, 3);
      const dst = reflect(digit.joints[j]);
      source.push(src);
      target.push(dst);
      const sourceDistance = 0.42 - src[1];
      const delta = dst.map((value, k) => value - wrist[k]);
      const targetDistance = handDot(delta, axis);
      longitudinalNumerator += sourceDistance * targetDistance;
      longitudinalDenominator += sourceDistance * sourceDistance;
    }
  }
  const scaleY = longitudinalNumerator / longitudinalDenominator;
  if (!Number.isFinite(scaleY) || scaleY <= 1e-8) {
    throw new Error('SDF hand digit landmarks produced an invalid wrist-to-finger scale.');
  }

  const xAxis = acrossAxis.map(value => value * scaleX);
  const yAxis = axis.map(value => -value * scaleY);
  const zAxis = depthAxis.map(value => value * scaleZ);
  // Local y = 0.42 is the SDF wrist cut; pin that entire cut plane to DDD's
  // forearm boundary center rather than fitting translation from the fingers.
  const translation = wrist.map((value, i) => value - yAxis[i] * 0.42);
  const matrix = new Three.Matrix4().set(
    xAxis[0], yAxis[0], zAxis[0], translation[0],
    xAxis[1], yAxis[1], zAxis[1], translation[1],
    xAxis[2], yAxis[2], zAxis[2], translation[2],
    0, 0, 0, 1
  );

  let digitError = 0;
  const point = new Three.Vector3();
  for (let i = 0; i < source.length; i++) {
    point.fromArray(source[i]).applyMatrix4(matrix);
    digitError += point.distanceToSquared(new Three.Vector3(...target[i]));
  }
  const digitRms = Math.sqrt(digitError / source.length);

  // Radial residual of the real forearm loop against the SDF's elliptical
  // wrist opening. A small residual means the cuff and cap have compatible
  // proportions even though their source tessellations differ.
  let wristError = 0;
  for (const point of boundary) {
    const delta = point.map((value, i) => value - wrist[i]);
    const across = handDot(delta, acrossAxis) / frontRadius;
    const depth = handDot(delta, depthAxis) / outRadius;
    const residual = Math.hypot(across, depth) - 1;
    wristError += residual * residual;
  }
  const wristRms = Math.sqrt(wristError / boundary.length);
  return {
    matrix, rms: digitRms, digitRms, wristRms,
    scale: {x: scaleX, y: scaleY, z: scaleZ},
    wristRadii: {front: frontRadius, out: outRadius}
  };
}

/**
 * The hand's flat end cap sits inside the forearm but bends the shading at the
 * seam. Drop it and carry the open rim just past the cut, so no gap shows.
 */
function openCuff(geometry) {
  const position = geometry.getAttribute('position'), index = geometry.index.array, kept = [];
  for (let i = 0; i < index.length; i += 3) {
    const face = [index[i], index[i + 1], index[i + 2]];
    if (!face.every(v => position.getY(v) > 0.405)) kept.push(...face);
  }
  for (let v = 0; v < position.count; v++) if (position.getY(v) > 0.37) position.setY(v, 0.43);
  geometry.setIndex(kept);
  geometry.computeVertexNormals();
}

/**
 * The hand's cuff overlaps the end of the forearm and catches the light at a
 * different angle, which draws a band round the wrist. Lean the cuff's normals
 * toward the forearm's, fading out over the heel of the hand.
 */
function blendWristNormals(Three, hand, matrix, body, wrist, axis, reach) {
  const p = body.getAttribute('position'), n = body.getAttribute('normal');
  const centre = new Three.Vector3(...wrist), point = new Three.Vector3();
  const near = [];
  for (let i = 0; i < p.count; i++) {
    // Skip the forearm's hidden end cap, whose normals point along the arm.
    const along = n.getX(i) * axis[0] + n.getY(i) * axis[1] + n.getZ(i) * axis[2];
    if (Math.abs(along) < 0.5 && point.fromBufferAttribute(p, i).distanceTo(centre) < reach) near.push(i);
  }
  const position = hand.getAttribute('position'), normal = hand.getAttribute('normal');
  // Normals go into body space by the inverse transpose, and back by the transpose.
  const back = new Three.Matrix3().setFromMatrix4(matrix).transpose();
  const own = new Three.Vector3(), other = new Three.Vector3();
  for (let v = 0; v < position.count; v++) {
    const weight = smoothBetween(-0.1, 0.4, position.getY(v));
    if (weight <= 0 || !near.length) continue;
    point.fromBufferAttribute(position, v).applyMatrix4(matrix);
    let best = near[0], bestDistance = Infinity;
    for (const i of near) {
      const d = (p.getX(i) - point.x) ** 2 + (p.getY(i) - point.y) ** 2 + (p.getZ(i) - point.z) ** 2;
      if (d < bestDistance) { best = i; bestDistance = d; }
    }
    other.fromBufferAttribute(n, best).applyMatrix3(back).normalize();
    own.fromBufferAttribute(normal, v).lerp(other, weight).normalize();
    normal.setXYZ(v, own.x, own.y, own.z);
  }
}

function attachSdfHands(Three, bodyGroup, bodyGeometry, material) {
  const landmarks = bodyGeometry.userData.bodySurface.landmarks;
  const template = bakedHand?.clone() ?? createSdfHandGeometry();
  openCuff(template);
  const nailMaterial = new Three.MeshPhysicalMaterial({
    color: 0xc9aaa3, roughness: 0.43, metalness: 0,
    clearcoat: 0.14, clearcoatRoughness: 0.34, side: Three.DoubleSide
  });
  applyNailTexture(nailMaterial);
  const hands = [];
  try {
    for (const side of ['right', 'left']) {
      const geometry = template.clone();
      const group = new Three.Group();
      group.name = 'SDF anatomical ' + side + ' hand';
      const fit = fitSdfHandTransform(Three, landmarks, side);
      group.matrixAutoUpdate = false;
      group.matrix.copy(fit.matrix);
      const wrist = side === 'left' ? [-landmarks.wrist[0], ...landmarks.wrist.slice(1)] : landmarks.wrist;
      const along = landmarks.wristFrame.axis;
      const axis = side === 'left' ? [-along[0], ...along.slice(1)] : along;
      blendWristNormals(Three, geometry, fit.matrix, bodyGeometry, wrist, axis,
        3 * Math.max(fit.wristRadii.front, fit.wristRadii.out));
      group.userData.landmarkFitRms = fit.digitRms;
      group.userData.digitFitRms = fit.digitRms;
      group.userData.wristBoundaryFitRms = fit.wristRms;
      group.userData.wristScale = fit.scale;
      group.userData.source = 'sleepy-zone/sleepy-character-lab/research/lace-study';
      const skin = new Three.Mesh(geometry, material);
      skin.name = side + ' SDF hand skin';
      skin.castShadow = true;
      skin.receiveShadow = true;
      group.add(skin);
      const plates = createSdfNails(group, nailMaterial);
      plates.forEach((plate, index) => {
        plate.name = side + ' nail · ' + SDF_DIGIT_NAMES[index];
        plate.castShadow = true;
        plate.receiveShadow = true;
      });
      bodyGroup.add(group);
      hands.push({side, group, mesh: skin, geometry, plates, fitRms: fit.digitRms,
        digitFitRms: fit.digitRms, wristFitRms: fit.wristRms});
    }
  } catch (error) {
    for (const hand of hands) {
      hand.group.removeFromParent();
      hand.geometry.dispose();
      hand.plates.forEach(plate => plate.geometry.dispose());
    }
    nailMaterial.dispose();
    throw error;
  } finally {
    template.dispose();
  }
  return {hands, nailMaterial};
}

/**
 * Opt-in: join the upper body to a body from createParametricBody. The existing
 * meshes are not modified; only the waist cap is hidden until dispose().
 * Arms must be left out of skirt-outline fitting, so body.meshes is untouched.
 */
export function attachUpperBody({THREE: Three = THREE, body, bodyGroup, material, ...options}) {
  const bodyParameters = normalizeBodyParameters(options.bodyParameters);
  const geometry = createUpperBodyGeometry({
    THREE: Three, ...options, bodyParameters, seam: readTorsoSeam(body.geometry)
  });
  const meshes = [geometry, createNeckCapGeometry(geometry, Three)].map(g => {
    const mesh = new Three.Mesh(g, material);
    mesh.name = g.name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bodyGroup.add(mesh);
    return mesh;
  });
  const head = new Three.Mesh(createHeadGeometry(geometry, Three, bodyParameters), material);
  head.name = head.geometry.name;
  const face = sculptFace(Three, head);
  blendNeckNormals(Three, geometry, head.geometry);
  face.keepNeckNormals();
  head.castShadow = true;
  head.receiveShadow = true;
  bodyGroup.add(head);
  const cap = body.meshes.find(mesh => mesh.geometry.name === 'Parametric waist cap');
  const wasVisible = cap?.visible;
  if (cap) cap.visible = false;
  const {hands, nailMaterial} = attachSdfHands(Three, bodyGroup, geometry, material);
  return {
    mesh: meshes[0], meshes, head, face, hands,
    dispose() {
      for (const mesh of meshes) { mesh.removeFromParent(); mesh.geometry.dispose(); }
      head.removeFromParent();
      head.geometry.dispose();
      for (const hand of hands) {
        hand.group.removeFromParent();
        hand.geometry.dispose();
        hand.plates.forEach(plate => plate.geometry.dispose());
      }
      nailMaterial.dispose();
      if (cap) cap.visible = wasVisible;
    }
  };
}
