import * as THREE from 'three';
import {BODY_REFERENCE_FRAME, applyBodyParameterMorph, normalizeBodyParameters} from './body-parameters.js';

const TAU = Math.PI * 2;
const HEIGHT = 3.92;
const FOOT_BLEND_HEIGHT = 1.12;
const FOOT_BASELINE = -0.54;
const UPPER_BAND = 3.68;
const SEAT_RAIL_HEIGHT = 3.55;
const SEAT_RAIL_OFFSET = -0.035;
const SEAT_RAIL_SAMPLES = 256;
const ANGULAR_LIMIT = 0.75 * Math.PI;
const ANGULAR_SEGMENTS = 128;
const ROWS = 184;
const COMPRESSED_ROWS = 22;
const COMPRESSED_FACTOR = 3;
const REGULAR_ROWS = 140;
const COMPRESSED_EXTRA = COMPRESSED_ROWS * (COMPRESSED_FACTOR - 1);
const TOTAL_ROWS = REGULAR_ROWS + COMPRESSED_EXTRA;
const LOWER_FOOT_ROWS = 27;
const BRIDGE_TRANSVERSE_SEGMENTS = 256;
const REFERENCE_CM = 0.04824121; // studio units per STL centimetre
const SCENE_UNITS_PER_METER = REFERENCE_CM * 100;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

// Approximate digitization of the supplied medial-gap plot.
// Columns: distance below the fork (cm), measured gap between thighs (cm).
const MEDIAL_GAP_PROFILE_CM = Object.freeze([
  [0, 0], [0.5, 0.6], [1, 0.8], [1.5, 1.05], [2, 1.33], [2.5, 1.54],
  [3, 1.72], [3.5, 1.84], [4, 1.94], [4.5, 2.05], [5, 2.25],
  [5.5, 2.5], [6, 2.85], [6.5, 3.25], [7, 3.68], [7.5, 4.08],
  [8, 4.47], [8.5, 5.3]
]);

// Scan-derived anterior frontCenterTransition carry for the inner-thigh bridge.
// Columns: height above the model's lowerCenter fork (cm), anterior carry (cm).
// Digitized from the per-part profile residuals against the bilateral-average
// reference scan: the inner-bridge cells at 0.125-1.125 cm lateral, heights
// -21.25 to -18.75 cm, sit 2.7 to 0.6 cm behind the reference while the leg
// shells stay near it. The ~0.55 cm medial-band deficit the leg shells share
// is subtracted first, so the carried bridge meets the legs' own medial level
// instead of stepping past their junction.
const FRONT_CENTER_CARRY_PROFILE_CM = Object.freeze([
  [0, 2.30], [0.10, 2.16], [0.60, 1.11], [1.10, 0.79],
  [1.60, 0.49], [2.10, 0.20], [2.60, 0.02], [3.10, 0]
]);

// Lower-body rear-surface detail for the bridge's rear band. The per-part
// reference profiles measure only the anterior surface, so unlike the
// frontCenterTransition carry these carry no scan-derived residual: they encode the
// bilateral-average rear pelvic transition the plain chord strip was missing — the
// rear pelvic center mound just behind the fork, its flanking rearPelvic
// hollows, the outer rear recesses around the posterior transition, and a
// faint posterior centerline seam. All positions are physical: `arc` is the
// distance (cm) behind the fork pole along the strip's section centres,
// `lateral` the signed distance (cm) from the midline; amplitudes stay at
// soft-tissue scale.
const REAR_PELVIC_DETAIL_CM = Object.freeze({
  dome: {amplitude: 0.40, arc: 1.4, arcWidth: 0.9, lateral: 0, lateralWidth: 0.90},
  pairedRearRecesses: {amplitude: 0.13, arc: 1.7, arcWidth: 1.1, lateral: 1.5, lateralWidth: 0.90},
  outerRearRecesses: {amplitude: 0.16, arc: 4.8, arcWidth: 1.1, lateral: 1.6, lateralWidth: 1.00},
  posteriorDip: {amplitude: 0.14, arc: 4.7, arcWidth: 1.0, lateral: 0, lateralWidth: 0.75},
  perinealPlateau: {amplitude: 0.24, arc: 2.65, arcWidth: 1.5, lateralWidth: 1.15},
  centerlineSeam: {amplitude: 0, arcFrom: 1.8, arcTo: 5.2, lateral: 0, lateralWidth: 0.22}
});


function smooth(a, b, value) {
  const t = clamp((value - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function gaussian(value, center, width) {
  return Math.exp(-Math.pow((value - center) / width, 2));
}

function sampleReferenceProfile(table, coordinate, component = 1) {
  if (coordinate <= table[0][0]) return table[0][component];
  const last = table.at(-1);
  if (coordinate >= last[0]) return last[component];
  let index = 0;
  while (index < table.length - 2 && coordinate > table[index + 1][0]) index++;
  const a = table[index], b = table[index + 1];
  return lerp(a[component], b[component],
    (coordinate - a[0]) / (b[0] - a[0]));
}

function sampleHermite(table, slopes, coordinate, component) {
  let segment = 0;
  while (segment < table.length - 2 && coordinate > table[segment + 1][0]) segment++;
  const a = table[segment];
  const b = table[segment + 1];
  const span = b[0] - a[0];
  const t = clamp((coordinate - a[0]) / span, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * a[component]
    + (t3 - 2 * t2 + t) * span * slopes[segment][component]
    + (-2 * t3 + 3 * t2) * b[component]
    + (t3 - t2) * span * slopes[segment + 1][component];
}

function sourceToStudio(geometry) {
  const position = geometry.getAttribute('position');
  const values = position.array;
  for (let i = 0; i < values.length; i += 3) {
    const sourceY = values[i + 1];
    const sourceZ = values[i + 2];
    values[i + 1] = sourceZ;
    values[i + 2] = sourceY - BODY_REFERENCE_FRAME.sourceHeightOffset;
  }
  position.needsUpdate = true;

  const index = geometry.index;
  if (index) {
    const values = index.array;
    for (let i = 0; i < values.length; i += 3) {
      const swap = values[i + 1];
      values[i + 1] = values[i + 2];
      values[i + 2] = swap;
    }
    index.needsUpdate = true;
  }

  // The axis swap is a reflection and the winding is flipped with it, so the
  // normals only need the same swap. Recomputing them would reopen the seams.
  const normal = geometry.getAttribute('normal');
  for (let i = 0; i < normal.count; i++) {
    normal.setXYZ(i, normal.getX(i), normal.getZ(i), normal.getY(i));
  }
  normal.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function stitchPeriodicNormals(geometry, angularSegments, rows, side = 0, mirrorRow = null) {
  const normal = geometry.getAttribute('normal');
  if (!normal) return;
  for (let row = 0; row <= rows; row++) {
    const first = row * (angularSegments + 1);
    const last = first + angularSegments;
    const nx = normal.getX(first) + normal.getX(last);
    const ny = normal.getY(first) + normal.getY(last);
    const nz = normal.getZ(first) + normal.getZ(last);
    const length = Math.hypot(nx, ny, nz) || 1;
    normal.setXYZ(first, nx / length, ny / length, nz / length);
    normal.setXYZ(last, nx / length, ny / length, nz / length);
  }

  if (side && mirrorRow !== null) {
    const mirror = column => (angularSegments * 1.5 - column + angularSegments) % angularSegments;
    for (let column = 0; column < angularSegments; column++) {
      const other = mirror(column);
      if (other <= column) continue;
      const nx = normal.getX(column) + normal.getX(other);
      const ny = normal.getY(column) + normal.getY(other);
      const nz = normal.getZ(column) + normal.getZ(other);
      const length = Math.hypot(nx, ny, nz) || 1;
      normal.setXYZ(column, nx / length, ny / length, nz / length);
      normal.setXYZ(other, nx / length, ny / length, nz / length);
    }
    normal.setXYZ(angularSegments, normal.getX(0), normal.getY(0), normal.getZ(0));
    const seamColumns = side > 0
      ? [angularSegments / 8, 3 * angularSegments / 8]
      : [5 * angularSegments / 8, 7 * angularSegments / 8];
    for (let row = mirrorRow; row <= rows; row++) {
      for (const column of seamColumns) {
        const index = row * (angularSegments + 1) + column;
        const ny = normal.getY(index);
        const nz = normal.getZ(index);
        const length = Math.hypot(ny, nz) || 1;
        normal.setXYZ(index, 0, ny / length, nz / length);
      }
    }
  }
  normal.needsUpdate = true;
}

function buildGrid(angularSegments, verticalSegments, sample, side = 0, skipStartRow = 0, mirrorRow = null, uvRowMap = null) {
  const columns = angularSegments + 1;
  const positions = new Float32Array(columns * (verticalSegments + 1) * 3);
  const uvs = new Float32Array(columns * (verticalSegments + 1) * 2);
  const indices = [];
  const point = new THREE.Vector3();

  for (let row = 0; row <= verticalSegments; row++) {
    for (let column = 0; column <= angularSegments; column++) {
      const u = column / angularSegments;
      const v = row / verticalSegments;
      const index = row * columns + column;
      sample(u, v, row, point);
      point.toArray(positions, index * 3);
      uvs[index * 2] = u;
      uvs[index * 2 + 1] = uvRowMap ? uvRowMap(row) : v;
    }
  }

  for (let row = 0; row < verticalSegments; row++) {
    for (let column = 0; column < angularSegments; column++) {
      const base = row * columns + column;
      const next = base + columns;
      const omit = side && row >= skipStartRow
        && side * Math.sin(((column + 0.5) / angularSegments - 0.5) * TAU) < -Math.SQRT1_2;
      if (!omit) indices.push(base, base + 1, next + 1, base, next + 1, next);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  stitchPeriodicNormals(geometry, angularSegments, verticalSegments, side, mirrorRow);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.parametric = {
    angularSegments,
    verticalSegments,
    sourceAxis: 'Y-up',
    studioAxis: 'Z-up'
  };
  return geometry;
}

function createEvaluator(config) {
  const {
    profile, slopes,
    torsoSections, torsoSlopes,
    thighArch, archSlopes,
    legOpening, openingSlopes,
    seatSections, seatSlopes,
    footSections, footSlopes,
    toeOutline, toeSlopes,
    dorsalArch, dorsalArchSlopes,
    frontTurn, turnSlopes
  } = config;

  const sampleProfile = (table, tangent, coordinate, channel) =>
    sampleHermite(table, tangent, coordinate, channel);
  const bodyProfile = (height, channel) => sampleProfile(profile, slopes, height, channel);
  const torsoAt = height => ({
    width: sampleProfile(torsoSections, torsoSlopes, height, 1),
    front: sampleProfile(torsoSections, torsoSlopes, height, 2),
    back: sampleProfile(torsoSections, torsoSlopes, height, 3)
  });
  const widthCurve = value => 3.008 + 0.72 * (value - 0.275) ** 2 + 0.035 * gaussian(value, 0, 0.11);
  const legCorrection = (height, side) => side < 0
    ? 0.018 * (1 - smooth(2.76, 3.19, height))
    : 0;
  const upperArch = (height, lateral, sign) => {
    const offset = 0.006 * smooth(3.085, 3.16, height)
      * (1 - smooth(3.16, 3.25, height)) * smooth(0.78, 1, lateral);
    const front = sampleProfile(thighArch, archSlopes, height, 1) - offset;
    const back = sampleProfile(thighArch, archSlopes, height, sign >= 0 ? 2 : 3);
    const blend = (1 - lateral) / (1 - Math.SQRT1_2);
    const overshoot = Math.max(0, blend - 1);
    return front + (back - front) * blend
      + 0.075 * overshoot * overshoot
      + 0.06 * overshoot * smooth(0, 0.36, overshoot) * smooth(2.74, 3.12, height);
  };
  const centerline = (height, side) => {
    const gaussianHip = gaussian(height, 1.6, 0.7);
    const center = 0.407
      + 0.063 * (1 - smooth(0.32, 1.64, height))
      - 0.044 * gaussian(height, 1.63, 0.56)
      + 0.022 * smooth(2.1, 3.23, height)
      - 0.053 * (1 - smooth(0.3, 1.23, height));
    const waistWidth = bodyProfile(height, 1);
    const depth = 0.5 * (bodyProfile(height, 2) + bodyProfile(height, 4))
      + (side < 0 ? -0.085 + 0.01 * gaussianHip : 0.018)
        * (1 - smooth(2.33, 3.21, height));
    return {x: side * center + (side < 0 ? 0.009 * gaussianHip : 0), z: depth, width: waistWidth};
  };
  const halfDepth = height => 0.5 * (bodyProfile(height, 2) - bodyProfile(height, 4));
  const basePelvis = (height, sinAngle, cosAngle, dimensions = torsoAt(height)) => {
    const lateral = dimensions.width * sinAngle;
    const absoluteLateral = Math.abs(lateral);
    const midDepth = 0.5 * (dimensions.front + dimensions.back);
    const half = 0.5 * (dimensions.front - dimensions.back);
    const front = Math.max(0, cosAngle);
    const rear = Math.max(0, -cosAngle);
    const rearBlend = 1 - smooth(3.8, 3.975, height);
    const shapingHeight = widthCurve(absoluteLateral);
    const pelvic = gaussian(height, 3.38, 0.52) * smooth(shapingHeight - 0.18, shapingHeight + 0.14, height);
    const contourA = 0.048 * gaussian(absoluteLateral, 0.34, 0.32) * pelvic;
    const contourB = (0.148 * gaussian(height, 3.31, 0.36) + 0.041 * gaussian(height, 3.65, 0.33))
      * gaussian(lateral, 0, 0.096 + 0.055 * smooth(3.3, 3.87, height));
    const contourC = 0.023 * gaussian(height, 3.99, 0.24) * gaussian(lateral, 0, 0.091)
      + 0.008 * gaussian(height, 3.91, 0.18) * gaussian(absoluteLateral, 0.245, 0.11);
    const frontFold = 0.03 * gaussian(lateral, 0, 0.39) * gaussian(height, 3.86, 0.33)
      + 0.012 * gaussian(lateral, 0, 0.3) * gaussian(height, 3.54, 0.25);
    const rearFold = 0.023 * gaussian(absoluteLateral, 0.55, 0.155) * gaussian(height, 4, 0.25);
    const rearPower = Math.pow(rear, 1 - 0.27 * rearBlend);
    return new THREE.Vector3(
      lateral,
      height,
      midDepth + half * (front - rearPower)
        + rearBlend * ((contourB + contourC - contourA) * rear
          + (frontFold + rearFold) * front)
    );
  };

  const rowMap = row => (row < COMPRESSED_ROWS * COMPRESSED_FACTOR
    ? row / COMPRESSED_FACTOR
    : row - COMPRESSED_EXTRA) / REGULAR_ROWS;
  const rowIndex = coordinate => {
    const scaled = coordinate * REGULAR_ROWS;
    return scaled < COMPRESSED_ROWS
      ? scaled * COMPRESSED_FACTOR
      : scaled + COMPRESSED_EXTRA;
  };
  const startRow = Math.round(rowIndex(3.18 / HEIGHT));
  const mirrorRow = Math.ceil(rowIndex(3.42 / HEIGHT));
  const lowerFoldHeight = rowMap(mirrorRow) * HEIGHT;

  const mainBody = (u, height, side) => {
    const angle = height * HEIGHT;
    const theta = (u - 0.5) * TAU;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    const lateralDepth = -sinTheta * side;
    const profileWidth = bodyProfile(angle, 1);
    const profileDepth = halfDepth(angle);
    const center = centerline(angle, side);
    const front = Math.max(0, cosTheta);
    const rear = Math.max(0, -cosTheta);
    const sideChest = side < 0 ? 1.59 : 1.63;
    const chestAlong = (angle - sideChest) / 0.147;
    const chestWidth = 0.32 + 0.18 * clamp((chestAlong + 1) * 0.5, 0, 1);
    const chestDistance = Math.hypot((lateralDepth - 0.055) / chestWidth, chestAlong + 0.074 * lateralDepth);
    const chest = 0.023 * Math.exp(-Math.pow(chestDistance, 2.65));
    const chestDetail = 0.023 * gaussian(angle, sideChest - 0.1, 0.1) * gaussian(lateralDepth, -0.5, 0.25)
      + 0.015 * gaussian(angle, sideChest - 0.05, 0.12) * gaussian(lateralDepth, 0.56, 0.22)
      + 0.007 * gaussian(angle, sideChest - 0.15, 0.065) * gaussian(lateralDepth, 0.12, 0.36);
    const lowerFold = 0.032 * gaussian(angle, sideChest + 0.24, 0.18) * gaussian(lateralDepth, 0.58, 0.34);
    const innerFold = 0.008 * gaussian(angle, sideChest - 0.245, 0.145) * gaussian(lateralDepth, 0.065, 0.24);
    const sacral = 0.014 * gaussian(angle, 2.39, 0.39) * gaussian(lateralDepth, -0.25, 0.44);
    const lateralCrease = 0.01 * gaussian(angle, 1.44, 0.17) * sinTheta * sinTheta;
    const posteriorHip = 0.026 * gaussian(angle, 0.97, 0.24) * gaussian(lateralDepth, 0.44, 0.27)
      + 0.016 * gaussian(angle, 1.05, 0.23) * gaussian(lateralDepth, -0.4, 0.27);
    const outerposteriorHip = 0.016 * gaussian(angle, sideChest + 0.1, 0.25)
      * (gaussian(lateralDepth, -0.58, 0.21) + 0.78 * gaussian(lateralDepth, 0.58, 0.19));
    const lowerposteriorHipMix = smooth(0.28, 0.65, angle) * (1 - smooth(1.53, 1.79, angle));
    const upperposteriorHipMix = smooth(1.03, 1.28, angle) * (1 - smooth(2.08, 2.4, angle));
    const posteriorHipBlend = lerp(posteriorHip, 0.015 * gaussian(angle, 0.97, 0.26) * gaussian(lateralDepth, 0.43, 0.405)
      + 0.01 * gaussian(angle, 1.05, 0.25) * gaussian(lateralDepth, -0.39, 0.405), lowerposteriorHipMix);
    const upperBlend = lerp(outerposteriorHip, 0.012 * gaussian(angle, sideChest + 0.1, 0.25)
      * (gaussian(lateralDepth, -0.58, 0.3) + 0.78 * gaussian(lateralDepth, 0.58, 0.29)), upperposteriorHipMix);
    const centerGroove = 0.02 * gaussian(angle, sideChest - 0.025 + 0.024 * lateralDepth, 0.15)
      * gaussian(lateralDepth, 0.03, 0.58);
    const medialFold = 0.022 * gaussian(angle, 0.87, 0.3) * Math.max(0, lateralDepth)
      + 0.014 * gaussian(angle, 1.07, 0.24) * Math.max(0, -lateralDepth);
    const tension = (0.01 + 0.005 * lateralDepth)
      * gaussian(angle, sideChest + 0.02, 0.13) * lateralDepth * lateralDepth;

    const point = new THREE.Vector3(
      center.x + (profileWidth + medialFold + tension) * sinTheta,
      angle + legCorrection(angle, side),
      center.z + profileDepth * cosTheta
        + (chest + lowerFold + innerFold + sacral - chestDetail - lateralCrease) * front
        + (centerGroove - upperBlend - posteriorHipBlend) * rear
    );

    if (lateralDepth < 0 && angle > 0.32 && angle < 1.48) {
      const correction = smooth(0.32, 1.03, angle) * (1 - smooth(1.03, 1.48, angle));
      point.x -= side * 0.028 * correction * lateralDepth * lateralDepth;
    }

    if (angle < 1.25) {
      const transition = smooth(0.02, 0.98, angle);
      const navel = gaussian(angle, 0.48, 0.5);
      point.z += navel * front * (
        0.006 * gaussian(lateralDepth, 0.25 - 0.2 * transition, 0.4)
        - 0.0015 * gaussian(lateralDepth, -0.13, 0.32)
      );
      const abdomen = gaussian(angle, 0.6 - 0.1 * lateralDepth, 0.32);
      point.x += sinTheta * (abdomen * (0.012 + 0.006 * lateralDepth)
        + 0.0069 * gaussian(angle, 0.151, 0.112) * smooth(0.12, 0.92, lateralDepth));
      point.z += rear * (
        0.008 * gaussian(angle, 0.22, 0.29) * gaussian(Math.abs(sinTheta), 0.48, 0.3)
        - 0.012 * gaussian(angle, 0.2, 0.29) * gaussian(sinTheta, 0, 0.38)
        - 0.011 * abdomen * sinTheta * sinTheta
      );
    }

    if (angle > 2.86) {
      const footTransition = thisFootTransition(angle, side, sinTheta, cosTheta);
      const transition = smooth(2.86, UPPER_BAND, angle);
      const seatY = 3.255 + 0.016 * Math.min(1, Math.abs(cosTheta) / Math.SQRT1_2)
        - (0.036 + 0.033 * rear) * smooth(0.5, 0.71, lateralDepth) * smooth(0.12, 0.65, Math.abs(cosTheta));
      const seatBlend = smooth(seatY - 0.139, seatY, angle) * smooth(0.51, 0.705, lateralDepth);
      point.y = lerp(point.y, angle, seatBlend);
      point.x = lerp(point.x, footTransition.x, transition);
      const frontBlend = smooth(2.87, 3.56, angle);
      const sideBlend = smooth(2.86, 3.64, angle);
      const blend = lerp(sideBlend, frontBlend, rear);
      point.z = lerp(point.z, footTransition.z, blend + (1 - blend) * seatBlend);
      point.z -= 0.012 * gaussian(angle, 3.21, 0.2) * rear;
      const contour = smooth(2.74, 3.14, angle) * (1 - smooth(3.31, 3.67, angle));
      point.z += 0.009 * contour * gaussian(lateralDepth, 0.1, 0.82) * front;
      if (angle < 3.918) {
        const soft = smooth(0.015, 0.24, point.z);
        const medial = 0.018 * gaussian(point.x, 0, 0.29) * gaussian(angle, 3.64, 0.21);
        const lateral = 0.029 * gaussian(point.x, 0, 0.23) * gaussian(angle, 3.255, 0.119);
        point.z += soft * (0.62 * medial - lateral) * (1 - smooth(3.81, 3.916, angle));
      }
    }

    if (lateralDepth > 0.42 && angle > 2.48 && angle < UPPER_BAND) {
      const transition = smooth(2.48, 2.71, angle) * smooth(0.42, Math.SQRT1_2 - 1e-8, lateralDepth);
      const arch = upperArch(angle, lateralDepth, cosTheta);
      const outer = thisFootTransition(angle, side, sinTheta, cosTheta).x;
      point.x += transition * (lerp(side * arch, outer, smooth(3.27, lowerFoldHeight, angle)) - point.x);
    }
    if (angle > 2.96 && angle < 3.62) {
      const crease = smooth(2.96, 3.21, angle) * (1 - smooth(3.21, 3.61, angle));
      point.z -= (point.z + 0.034) * crease * gaussian(point.x, 0, 0.19) * 0.33;
    }
    return point;
  };

  const thisFootTransition = (height, side, sinTheta, cosTheta) => {
    const section = torsoAt(height);
    const angle = Math.atan2(cosTheta, side * sinTheta);
    if (Math.abs(angle) <= 0.75 * Math.PI + 1e-8) {
      const narrowed = angle * (2 / 3);
      return basePelvis(height, side * Math.cos(narrowed), Math.sin(narrowed), section);
    }
    const rear = basePelvis(height, 0, -1, section).z;
    const front = basePelvis(height, 0, 1, section).z;
    return new THREE.Vector3(0, height, rear + (front - rear) * clamp(0.5 + cosTheta / Math.SQRT2, 0, 1));
  };

  const footClearance = (lateralX, heightY) => {
    const magnitude = Math.abs(lateralX);
    const center = 3.14 + 1.34 * magnitude - 0.52 * magnitude * magnitude;
    const fade = smooth(0.055, 0.195, magnitude) * (1 - smooth(0.53, 0.76, magnitude));
    const width = 0.094 + 0.042 * magnitude;
    return 0.044 * fade * gaussian(heightY, center, width) * (1 - smooth(3.83, 3.916, heightY));
  };
  const dorsalArchCorrection = (offsetX, heightY, along, side) => {
    if (along < 0.47 || along > 0.765 || heightY <= FOOT_BASELINE + 0.007) return 0;
    const coordinate = clamp((side * offsetX - 0.036 * along + 0.009) / 0.177, -0.7, 0.86);
    const center = sampleProfile(dorsalArch, dorsalArchSlopes, coordinate, 1);
    const magnitude = sampleProfile(dorsalArch, dorsalArchSlopes, coordinate, 2);
    const width = sampleProfile(dorsalArch, dorsalArchSlopes, coordinate, 3);
    const t = clamp(Math.abs(along - center) / width, 0, 1);
    return magnitude * Math.pow(1 - t * t, 3)
      * smooth(FOOT_BASELINE + 0.007, FOOT_BASELINE + 0.06, heightY);
  };

  const footSurface = (u, height, side, applyArch = true) => {
    const theta = (u - 0.5) * TAU;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    const lateral = side * sinTheta;
    const along = (1 + cosTheta) * 0.5;
    const taper = Math.min(height / 0.028, 1);
    const eased = height * taper * (2 - taper);
    const sample = channel => sampleProfile(footSections, footSlopes, channel === 2 || channel === 4 ? height : eased, channel);
    const halfWidth = sample(1);
    const arch = Math.pow(clamp((sample(3) - 0.43) / (0.716 - 0.43), 0, 1), 1.15);
    const toe = sampleProfile(toeOutline, toeSlopes, lateral, 2);
    const toeBlend = gaussian(lateral, -0.69, 0.26)
      + 0.79 * gaussian(lateral, -0.19, 0.18)
      + 0.67 * gaussian(lateral, 0.216, 0.16)
      + 0.54 * gaussian(lateral, 0.57, 0.14)
      + 0.4 * gaussian(lateral, 0.864, 0.105);
    const instepRidge = 0.009 * gaussian(height, 0.305, 0.115) * gaussian(lateral, -0.22, 0.56)
      * smooth(0.1, 0.83, cosTheta) * smooth(0.1, 0.19, height);
    const heelRise = (0.022 + 0.086 * smooth(-0.38, 0.88, -lateral)) * gaussian(height, 0.31, 0.08)
      * (1 - along) * smooth(0.12, 0.2, height);
    const axis = centerline(0, side);
    const lowness = 1 - smooth(0.1, 0.27, height);
    const rear = Math.max(0, -cosTheta);
    const ankleBand = smooth(0.31, 0.39, height) * (1 - smooth(0.5, 0.59, height));
    const profileAngle = cosTheta + 0.4 * lowness * cosTheta * (1 - cosTheta * cosTheta)
      - 0.84 * ankleBand * rear * (1 - rear);
    const lift = sample(4) + (sample(2) - sample(4)) * (0.5 + 0.5 * profileAngle);
    let y = FOOT_BASELINE + (lift - FOOT_BASELINE) * (1 - 0.1 * (lateral + 1) * 0.5 * lowness)
      + 0.28 * arch * toe + heelRise + instepRidge;
    const pits = gaussian(lateral, -0.391, 0.078) + gaussian(lateral, 0.018, 0.073)
      + gaussian(lateral, 0.405, 0.066) + gaussian(lateral, 0.739, 0.058);
    y -= 0.009 * pits * gaussian(height, 0.174, 0.052) * smooth(0.04, 0.55, cosTheta);
    y += 0.002 * toeBlend * gaussian(height, 0.15, 0.055) * Math.max(0, cosTheta) * smooth(0, 0.035, height);
    const foldHeight = 0.136 - 0.009 * lateral - 0.017 * lateral * lateral;
    const fold = 0.014 * gaussian(height, foldHeight, 0.035)
      + 0.005 * gaussian(height, 0.178, 0.04) * gaussian(lateral, -0.22, 0.2);
    y += (fold + 0.003 * pits * gaussian(height, foldHeight, 0.034))
      * smooth(0.05, 0.69, -cosTheta) * smooth(0.06, 0.12, height);

    const tipExtension = (0.012 - 0.003 * (lateral + 1) * 0.5) * (1 - smooth(0.042, 0.19, height));
    const outline = sampleProfile(toeOutline, toeSlopes, lateral, 1);
    const roundedOutline = 0.72 - 0.054 * lateral - 0.03 * lateral * lateral;
    const reach = lerp(outline, roundedOutline, smooth(0.052, 0.15, height));
    let depth = sample(5) + (sample(3) - sample(5)) * along + arch * (reach - 0.716) + tipExtension;

    const tendonMask = smooth(0.12, 0.23, height);
    const spread = 1 - 0.64 * smooth(0.19, 0.52, height);
    const tendonLateral = (lateral + 0.24 * (1 - spread)) / spread;
    const tendons = gaussian(tendonLateral, -0.61, 0.16) + 0.7 * gaussian(tendonLateral, -0.12, 0.12)
      + 0.52 * gaussian(tendonLateral, 0.34, 0.14) + 0.28 * gaussian(tendonLateral, 0.7, 0.13);
    y += 0.0065 * tendonMask * gaussian(height, 0.31, 0.15) * tendons * smooth(0.15, 0.8, cosTheta);

    // Ankle bones, Achilles tendon and heel detail.
    const ankle = smooth(0.31, 0.42, height);
    const outer = lateral > 0;
    const boneY = outer ? -0.205 : -0.145;
    const boneZ = outer ? -0.029 : 0.045;
    const bone = gaussian(y, boneY, 0.094) * gaussian(depth, boneZ, 0.107);
    const hollow = gaussian(y, boneY - 0.063, 0.054) * gaussian(depth, boneZ + 0.063, 0.067);
    const medial = smooth(0.3, 0.96, -lateral);
    const medialBone = 0.01 * gaussian(y, -0.259, 0.087) * gaussian(depth, 0.047, 0.17);
    const sideDetail = ankle * sinTheta * sinTheta
      * (0.035 * bone - 0.007 * hollow + medial * (medialBone - 0.006 * bone + 0.006 * hollow));
    const achilles = ankle * gaussian(y, -0.068, 0.235) * rear;
    const heel = ankle * gaussian(y, -0.395, 0.107) * rear;
    const waist = 0.011 * gaussian(height, 0.299, 0.057) * smooth(-0.2, 0.86, -lateral) * (1 - 0.55 * along);
    const width = halfWidth + sideDetail - 0.019 * achilles + 0.035 * heel - waist;
    const magnitude = Math.abs(sinTheta);
    depth += achilles * lerp(
      0.012 * gaussian(magnitude, 0.5, 0.24) - 0.022 * gaussian(sinTheta, 0, 0.32),
      0.008 * gaussian(magnitude, 0.5, 0.31) - 0.015 * gaussian(sinTheta, 0, 0.41),
      smooth(-0.32, -0.16, y))
      + 0.021 * ankle * gaussian(y, -0.238, 0.109) * rear * rear
      - 0.036 * ankleBand * rear * (1 - rear * rear)
      - 0.009 * heel * (0.6 + 0.4 * gaussian(sinTheta, 0, 0.55));

    const x = axis.x + sinTheta * width + side * (0.036 * depth - 0.009 * smooth(0.36, 0.58, depth));
    y += (side < 0 ? 0.018 : 0) * smooth(FOOT_BASELINE + 0.035, 0.18, y);
    if (applyArch) y += dorsalArchCorrection(x - axis.x, y, depth, side);
    return new THREE.Vector3(x, y, axis.z + depth);
  };

  const mapFootBody = height => height - 0.585 * (1 - smooth(0.6, FOOT_BLEND_HEIGHT, height));
  const mainWithOffset = (u, height, side, offset = 0) => {
    const point = mainBody(u, height / HEIGHT, side);
    if (offset) {
      const axis = centerline(height, side);
      const dx = point.x - axis.x;
      const dz = point.z - axis.z;
      const length = Math.hypot(dx, dz) || 1;
      point.x += offset * dx / length;
      point.z += offset * dz / length;
    }
    return point;
  };

  const blendedBody = (u, height, side, offset = 0) => {
    const mappedHeight = mapFootBody(height);
    if (height >= 0.7) return mainWithOffset(u, mappedHeight, side, offset);
    const foot = footSurface(u, height, side, true);
    if (height <= 0.575) return foot;
    const upper = mainWithOffset(u, mappedHeight, side, offset);
    return foot.lerp(upper, smooth(0.575, 0.7, height));
  };

  const seatRail = (() => {
    const samples = [];
    const append = (angle, height) => {
      const u = 0.5 + Math.atan2(Math.cos(angle), Math.sin(angle)) / TAU;
      const point = mainBody(u, height / HEIGHT, 1);
      const depth = point.z - SEAT_RAIL_OFFSET;
      const vertical = SEAT_RAIL_HEIGHT - point.y;
      samples.push([Math.atan2(depth, vertical), Math.hypot(depth, vertical)]);
    };
    const openingAngleAt = t => openingAt(ANGULAR_LIMIT + (TAU - 2 * ANGULAR_LIMIT) * t);
    for (let i = 0; i <= 80; i++) append(-ANGULAR_LIMIT, lerp(3.63, openingAngleAt(1), i / 80));
    for (let i = 1; i <= 160; i++) {
      const t = 1 - i / 160;
      append(ANGULAR_LIMIT + (TAU - 2 * ANGULAR_LIMIT) * t, openingAngleAt(t));
    }
    for (let i = 1; i <= 80; i++) append(ANGULAR_LIMIT, lerp(openingAngleAt(0), 3.63, i / 80));
    const rail = new Float64Array(SEAT_RAIL_SAMPLES + 1);
    let index = 0;
    for (let i = 0; i <= SEAT_RAIL_SAMPLES; i++) {
      const angle = Math.PI * (i / SEAT_RAIL_SAMPLES - 0.5);
      while (index < samples.length - 2 && angle > samples[index + 1][0]) index++;
      const a = samples[index], b = samples[index + 1];
      const radius = lerp(a[1], b[1], clamp((angle - a[0]) / (b[0] - a[0]), 0, 1));
      const cross = angle >= 0 ? 0.454 : 0.496;
      rail[i] = 1 / Math.hypot(Math.cos(angle) / 0.396, Math.sin(angle) / cross) - radius;
    }
    const flank = rail.map((value, at) => {
      let sum = 0, weight = 0;
      for (let d = -18; d <= 18; d++) {
        const w = gaussian(d, 0, 9);
        const sample = rail[clamp(at + d, 0, SEAT_RAIL_SAMPLES)];
        sum += w * sample;
        weight += w;
      }
      return sum / weight;
    });
    return {rail, flank};
  })();

  const medialGapBaselineCache = new Map();

  // The scan-derived outer ridge and its medial recess sit beyond the bridge's
  // narrow attachment span. Evaluate them on each mirrored front-medial leg
  // surface so their measured lateral positions are represented in the mesh.
  function foldOffsetsAt(point, u, sourceHeight, side) {
    const theta = (u - 0.5) * TAU;
    const medialFacing = -Math.sin(theta) * side;
    const anteriorFacing = Math.cos(theta);
    const frontMedialMask = smooth(0.30, 0.56, medialFacing)
      * smooth(0.38, 0.62, anteriorFacing);
    const heightMask = smooth(3.04, 3.15, sourceHeight)
      * (1 - smooth(3.42, 3.54, sourceHeight))
      * gaussian(sourceHeight, 3.30, 0.15);
    const lateralDistance = Math.abs(point.x);
    const outerCenter = lerp(0.082, 0.086, smooth(3.20, 3.40, sourceHeight));
    const medialGrooveCenter = lerp(0.042, 0.046, smooth(3.20, 3.40, sourceHeight));
    const outerMedialShoulder = smooth(0.052, 0.072, lateralDistance);
    const medialGrooveSupport = smooth(0.018, 0.035, lateralDistance);
    return {
      outerMedialFoldOffset: (0.0028 * SCENE_UNITS_PER_METER)
        * heightMask * frontMedialMask * outerMedialShoulder
        * gaussian(lateralDistance, outerCenter, 0.0492),
      medialGrooveOffset: -(0.00085 * SCENE_UNITS_PER_METER)
        * heightMask * frontMedialMask * medialGrooveSupport
        * gaussian(lateralDistance, medialGrooveCenter, 0.014)
    };
  }

  function seatAndPelvisCorrections(point, u, height, side, skipGapCorrection = false) {
    const sourceHeight = height * HEIGHT;
    const lateral = Math.abs(point.x);
    const frontness = Math.cos((u - 0.5) * TAU);
    if (Math.abs(point.x) < 0.3 && sourceHeight > 2.96 && sourceHeight < SEAT_RAIL_HEIGHT) {
      const y = SEAT_RAIL_HEIGHT - point.y;
      const z = point.z - SEAT_RAIL_OFFSET;
      const radius = Math.hypot(y, z);
      const t = clamp((Math.atan2(z, y) / Math.PI + 0.5) * SEAT_RAIL_SAMPLES, 0, SEAT_RAIL_SAMPLES - 1e-5);
      const index = Math.floor(t);
      const fraction = t - index;
      const rail = lerp(seatRail.rail[index], seatRail.rail[index + 1], fraction);
      const flank = lerp(seatRail.flank[index], seatRail.flank[index + 1], fraction);
      const blend = lerp(rail, flank, smooth(0.085, 0.16, lateral));
      const weight = (1 - smooth(0.065, 0.28, lateral))
        * smooth(2.96, 3.12, sourceHeight) * (1 - smooth(3.43, SEAT_RAIL_HEIGHT, sourceHeight));
      if (radius > 1e-8) {
        point.y -= blend * weight * y / radius;
        point.z += blend * weight * z / radius;
      }
    }

    if (sourceHeight > 2.94 && sourceHeight < HEIGHT) {
      const y = point.y;
      const pelvis = smooth(0.2, 0.68, frontness) * smooth(0.055, 0.2, lateral)
        * (1 - smooth(0.31, 0.58, lateral))
        * smooth(2.96, 3.26, y) * (1 - smooth(3.36, 3.65, y));
      if (pelvis > 0) {
        const center = centerline(sourceHeight, side);
        const nx = (point.x - center.x) / bodyProfile(sourceHeight, 1);
        const ny = (point.y - SEAT_RAIL_HEIGHT) / 0.396;
        const upperEllipse = 1 - nx * nx;
        const lowerEllipse = 1 - ny * ny;
        const upper = center.z + halfDepth(sourceHeight) * Math.sqrt(Math.max(0, upperEllipse));
        const lower = SEAT_RAIL_OFFSET
          + 0.454 * Math.sqrt(0.5 * (lowerEllipse + Math.hypot(lowerEllipse, 0.07)))
          - 0.13 * lateral * lateral;
        const target = 0.5 * (upper + lower + Math.hypot(upper - lower, 0.06));
        point.z += 0.68 * pelvis * (target - point.z);
      }
      point.z -= smooth(0.045, 0.27, point.z) * footClearance(point.x, point.y);
      const underside = (1 - (1 - smooth(0.03, 0.235, lateral)) * (1 - smooth(3.21, 3.48, y)))
        * smooth(0.2, 0.73, -frontness) * smooth(2.94, 3.3, y)
        * (1 - smooth(3.79, HEIGHT, y)) * (1 - smooth(0.4, 0.73, lateral));
      if (underside > 0) {
        const adjusted = y - (widthCurve(lateral) - 3.008) * (1 - smooth(3.18, 3.49, y));
        const a = sampleProfile(seatSections, seatSlopes, adjusted, 1);
        const b = sampleProfile(seatSections, seatSlopes, adjusted, 2);
        const c = sampleProfile(seatSections, seatSlopes, adjusted, 3);
        const k = 0.65 * gaussian(lateral, 0, 0.82 * c) + 0.35 * Math.max(0, 1 - lateral / 0.36) ** 2;
        const target = -a + b * k + 0.91 * Math.max(0, lateral - 0.3) ** 2;
        point.z += underside * (target - point.z);
      }
    }

    if (sourceHeight > 2.84 && sourceHeight < 3.42 && point.z < -0.12) {
      const width = Math.abs(point.x);
      const profile = widthCurve(width);
      const crease = smooth(0.02, 0.14, width) * (1 - smooth(0.44, 0.72, width));
      const sideWeight = smooth(0.18, 0.76, -frontness);
      const fold = 0.009 * gaussian(point.y, profile - 0.01, 0.08)
        - 0.006 * gaussian(point.y, profile + 0.105, 0.14);
      point.z += crease * sideWeight * fold
        * smooth(2.84, 2.96, sourceHeight) * (1 - smooth(3.23, 3.42, sourceHeight));
    }

    if (sourceHeight > 3 && sourceHeight < 3.43) {
      const angle = Math.atan2(Math.cos((u - 0.5) * TAU), side * Math.sin((u - 0.5) * TAU)) * 180 / Math.PI;
      if (angle > frontTurn[0][0] && angle < frontTurn.at(-1)[0]) {
        const weight = smooth(3, 3.16, sourceHeight) * (1 - smooth(3.26, 3.43, sourceHeight));
        point.x += side * weight * sampleProfile(frontTurn, turnSlopes, angle, 1);
        point.y += weight * sampleProfile(frontTurn, turnSlopes, angle, 2);
        point.z += weight * sampleProfile(frontTurn, turnSlopes, angle, 3);
      }
    }

    // Match the measured opening below the lowerCenter fork. Compute the existing
    // medial-front boundary once per height, then move the paired leg surfaces
    // symmetrically so the bridge receives the same evaluator positions.
    if (!skipGapCorrection && sourceHeight <= lowerFoldHeight) {
      const belowForkCm = (lowerFoldHeight - sourceHeight) / REFERENCE_CM;
      if (belowForkCm <= 11.5) {
        const sampleDepth = Math.min(8.5, belowForkCm);
        const targetHalfGap = 0.5
          * sampleReferenceProfile(MEDIAL_GAP_PROFILE_CM, sampleDepth) * REFERENCE_CM;
        const cacheKey = side + ':' + Math.round(sourceHeight * 1e6);
        let currentHalfGap = medialGapBaselineCache.get(cacheKey);
        if (currentHalfGap === undefined) {
          // The front/medial silhouette is approximately 45 degrees from the
          // anterior axis on each leg (u=0.375 on the right, 0.625 on the left).
          const medialU = 0.5 - side / 8;
          const medialPoint = seatAndPelvisCorrections(
            mainBody(medialU, height, side), medialU, height, side, true);
          currentHalfGap = side * medialPoint.x;
          medialGapBaselineCache.set(cacheKey, currentHalfGap);
        }
        const theta = (u - 0.5) * TAU;
        const medialDepth = -Math.sin(theta) * side;
        const frontFacing = Math.max(0, Math.cos(theta));
        const angularWeight = gaussian(medialDepth, Math.SQRT1_2, 0.34)
          * gaussian(frontFacing, Math.SQRT1_2, 0.34);
        const fadeBelowMeasuredRange = 1 - smooth(8.5, 11.5, belowForkCm);
        point.x += side * (targetHalfGap - currentHalfGap)
          * angularWeight * fadeBelowMeasuredRange;
      }
    }

    const foldOffsets = foldOffsetsAt(point, u, sourceHeight, side);
    point.z += foldOffsets.outerMedialFoldOffset + foldOffsets.medialGrooveOffset;
    return point;
  }

  function surface(u, v, side, normalOffset = 0) {
    const height = v * HEIGHT;
    if (height < FOOT_BLEND_HEIGHT) return blendedBody(u, height, side, normalOffset);
    return seatAndPelvisCorrections(mainBody(u, v, side), u, v, side);
  }

  function inverseSurface(u, height, side, normalOffset = 0) {
    if (height < FOOT_BLEND_HEIGHT + legCorrection(0, side)) {
      let low = 0.28;
      let high = FOOT_BLEND_HEIGHT;
      for (let i = 0; i < 16; i++) {
        const mid = 0.5 * (low + high);
        if (blendedBody(u, mid, side, 0).y < height) low = mid;
        else high = mid;
      }
      return blendedBody(u, 0.5 * (low + high), side, normalOffset);
    }
    let coordinate = clamp(height - legCorrection(height, side), 0, HEIGHT);
    let point = surface(u, coordinate / HEIGHT, side, normalOffset);
    for (let i = 0; i < 6 && Math.abs(height - point.y) > 1e-4; i++) {
      const next = clamp(coordinate + height - point.y, 0, HEIGHT);
      if (next === coordinate) break;
      coordinate = next;
      point = surface(u, coordinate / HEIGHT, side, normalOffset);
    }
    return point;
  }

  const angleMap = (u, side) => {
    const angle = (u - 0.5) * TAU;
    return Math.atan2(Math.cos(angle), side * Math.sin(angle));
  };
  function openingAt(angle) {
    return sampleProfile(legOpening, openingSlopes,
      (Math.atan2(Math.sin(angle), Math.cos(angle)) * 180) / Math.PI, 1);
  }
  const edgeOffset = (angle, side) => {
    const magnitude = Math.abs(angle);
    const boundary = Math.sign(angle) * ANGULAR_LIMIT;
    return smooth(ANGULAR_LIMIT - 0.3, ANGULAR_LIMIT, magnitude)
      * (openingAt(magnitude < ANGULAR_LIMIT ? boundary : angle) - rowMap(startRow) * HEIGHT);
  };
  const rowEase = (height, offset) =>
    height + offset * (1 - smooth(0, 0.19, Math.abs(height - rowMap(startRow) * HEIGHT)));

  return {
    openingAt,
    config,
    surface,
    inverseSurface,
    centerline,
    sampleProfile,
    sampleBodyProfile: bodyProfile,
    sampleTorso: torsoAt,
    samplePelvis: basePelvis,
    sampleFoot: footSurface,
    foldOffsetsAt,
    rowMap,
    rowIndex,
    startRow,
    mirrorRow,
    lowerFoldHeight,
    angleMap,
    edgeOffset,
    rowEase
  };
}

function createLegGeometry(Three, evaluator, side) {
  const {rowMap, angleMap, edgeOffset, rowEase, surface, startRow, mirrorRow} = evaluator;
  const columns = ANGULAR_SEGMENTS + 1;
  const outerMedialFoldOffsets = new Float32Array(columns * (ROWS + 1));
  const medialGrooveOffsets = new Float32Array(columns * (ROWS + 1));
  const geometry = buildGrid(ANGULAR_SEGMENTS, ROWS, (u, v, row, target) => {
    const mappedRow = rowMap(row);
    const adjusted = rowEase(mappedRow * HEIGHT, edgeOffset(angleMap(u, side), side));
    target.copy(surface(u, adjusted / HEIGHT, side, 0));
    const foldOffsets = evaluator.foldOffsetsAt(target, u, adjusted, side);
    const diagnosticIndex = row * columns + Math.round(u * ANGULAR_SEGMENTS);
    outerMedialFoldOffsets[diagnosticIndex] = foldOffsets.outerMedialFoldOffset;
    medialGrooveOffsets[diagnosticIndex] = foldOffsets.medialGrooveOffset;
    return target;
  }, side, startRow, mirrorRow, row => rowMap(row));
  geometry.setAttribute('outerMedialFoldOffset', new Three.BufferAttribute(outerMedialFoldOffsets, 1));
  geometry.setAttribute('medialGrooveOffset',
    new Three.BufferAttribute(medialGrooveOffsets, 1));
  geometry.name = side < 0 ? 'Body parametric left skin' : 'Body parametric right skin';
  const drawStart = LOWER_FOOT_ROWS * ANGULAR_SEGMENTS * 6;
  geometry.setDrawRange(drawStart, geometry.index.count - drawStart);
  geometry.userData.bodySurface = {
    kind: 'leg-skin',
    side,
    angularSegments: ANGULAR_SEGMENTS,
    verticalRows: ROWS,
    compressedRows: COMPRESSED_ROWS,
    compressedFactor: COMPRESSED_FACTOR,
    regularRows: REGULAR_ROWS,
    sourceDrawStartRow: LOWER_FOOT_ROWS,
    sourceSideWedgeStartRow: startRow,
    outerMedialFoldSurface: 'paired front-medial leg skin',
    outerMedialFoldAmplitudeMeters: 0.0028,
    outerMedialFoldCenterMetersFromMidline: [0.017, 0.0178],
    outerMedialFoldSigmaMeters: 0.0102,
    medialGrooveDepthMeters: 0.00085,
    medialGrooveCenterMetersFromMidline: [0.0087, 0.0095]
  };
  return geometry;
}

function applyProvidedFootSurface(Three, evaluator, side, geometry, bodyData) {
  const asset = bodyData?.data?.foot ?? bodyData?.foot;
  if (!asset) throw new Error('Body surface data has no foot payload.');
  const vertices = decodeTypedSurfaceData(asset.vertices, Float32Array, 'foot.vertices');
  const chart = decodeTypedSurfaceData(asset.chart, Float32Array, 'foot.chart');
  const midfoot = decodeTypedSurfaceData(asset.midfoot, Float32Array, 'foot.midfoot');
  const stride = 25;
  const angularSegments = ANGULAR_SEGMENTS;
  const columns = angularSegments + 1;
  const footRows = LOWER_FOOT_ROWS;
  const blendRows = 48;
  if (chart.length !== 3 * angularSegments * footRows
      || midfoot.length !== 20 * angularSegments * stride
      || asset.seam + angularSegments !== asset.nails
      || vertices.length % stride !== 0) {
    throw new Error('Provided foot chart or midfoot dimensions do not match the source leg topology.');
  }

  const center = evaluator.centerline(0, side);
  const lift = height => height + (side < 0 ? 0.018 : 0) * smooth(FOOT_BASELINE + 0.035, 0.18, height);
  const position = geometry.getAttribute('position');
  const reliefChart = new Float32Array(position.count * 4);
  const tissueRows = (blendRows - footRows) * columns;
  const tissue = new Float32Array(tissueRows * 9);

  // Source nr.make(): first 27 rows are directly laid out from the foot chart.
  for (let row = 0; row < footRows; row++) {
    for (let column = 0; column <= angularSegments; column++) {
      const wrapped = (side * column + angularSegments) % angularSegments;
      const chartOffset = (row * angularSegments + wrapped) * 3;
      const vertex = row * columns + column;
      position.setXYZ(
        vertex,
        center.x + side * chart[chartOffset],
        lift(chart[chartOffset + 1]),
        center.z + chart[chartOffset + 2]
      );
    }
  }

  // Rows 27..47 transition from the provided toe seam into the midfoot rows.
  for (let row = footRows; row < blendRows; row++) {
    for (let column = 0; column <= angularSegments; column++) {
      const wrapped = (angularSegments / 2 + side * column + angularSegments) % angularSegments;
      const vertex = row * columns + column;
      const recordSet = row === footRows ? vertices : midfoot;
      const recordIndex = stride * (
        row === footRows ? asset.seam + wrapped : (row - footRows - 1) * angularSegments + wrapped
      );
      const lateral = smooth(-0.65, 0.8, -Math.cos(column * TAU / angularSegments));
      const taper = 1 - smooth(32 + 4 * lateral, 45 + 3 * lateral, row);
      const arch = lateral * smooth(27, 45, row);
      const reliefBlend = smooth(0.018, 0.128, recordSet[recordIndex])
        * smooth(26, 36, row);
      const x = lerp(
        position.getX(vertex),
        center.x + side * (recordSet[recordIndex] + 0.021 * reliefBlend),
        taper
      );
      const y = lerp(
        position.getY(vertex),
        lift(recordSet[recordIndex + 1]) + 0.054 * arch,
        taper
      );
      const z = lerp(
        position.getZ(vertex),
        center.z + recordSet[recordIndex + 2] + 0.032 * arch,
        taper
      );
      position.setXYZ(vertex, x, y, z);
      reliefChart.set(recordSet.subarray(recordIndex + 12, recordIndex + 16), vertex * 4);
      reliefChart[vertex * 4 + 3] *= taper;
      for (let channel = 0; channel < 9; channel++) {
        tissue[(row - footRows) * columns * 9 + column * 9 + channel] =
          recordSet[recordIndex + 16 + channel] * taper;
      }
    }
  }

  // Source nr.make() foot contour correction O() on the lower leg shell.
  for (let column = 15; column < 61; column++) {
    const targetColumn = side > 0 ? column : angularSegments - column;
    const heel = smooth(31, 46, column);
    const arch = smooth(15, 30, column) * (1 - smooth(42, 61, column));
    for (let row = 30; row < 55; row++) {
      const vertex = row * columns + targetColumn;
      const t = (row - 29) / 26;
      const displacement = 16 * t * t * (1 - t) * (1 - t) * arch;
      position.setXYZ(
        vertex,
        position.getX(vertex) + side * displacement * (0.00565 + 0.0042 * heel),
        position.getY(vertex) - 0.0085 * displacement * heel,
        position.getZ(vertex) - 0.0035 * displacement * heel
      );
    }
  }

  position.needsUpdate = true;
  geometry.setAttribute('reliefChart', new Three.BufferAttribute(reliefChart, 4));
  geometry.userData.tissue = tissue;
  geometry.userData.bodySurface = {
    ...geometry.userData.bodySurface,
    footChartRows: footRows,
    footBlendEndRow: blendRows - 1,
    tissueRecordChannels: 9
  };
  geometry.computeVertexNormals();
  stitchPeriodicNormals(geometry, angularSegments, ROWS, side, evaluator.mirrorRow);
}

function decodeSurfaceBytes(descriptor, label) {
  if (!descriptor || typeof descriptor.backingBufferBase64 !== 'string') {
    throw new Error('Body surface data is missing the ' + label + ' backing buffer.');
  }
  const binary = atob(descriptor.backingBufferBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.byteLength !== descriptor.backingByteLength) {
    throw new Error('Body surface data ' + label + ' backing-buffer length mismatch.');
  }
  return bytes;
}

function decodeTypedSurfaceData(descriptor, Type, label) {
  const bytes = decodeSurfaceBytes(descriptor, label);
  if (bytes.byteLength % Type.BYTES_PER_ELEMENT) {
    throw new Error('Body surface data ' + label + ' byte length is misaligned.');
  }
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Type(buffer);
}

function createFootAssetGeometry(Three, evaluator, side, legGeometry, bodyData) {
  const asset = bodyData?.data?.foot ?? bodyData?.foot;
  if (!asset) throw new Error('Body surface data has no foot payload.');
  const vertices = decodeTypedSurfaceData(asset.vertices, Float32Array, 'foot.vertices');
  const indices = decodeTypedSurfaceData(asset.tri, Uint16Array, 'foot.tri');
  const chart = decodeTypedSurfaceData(asset.chart, Float32Array, 'foot.chart');
  const midfoot = decodeTypedSurfaceData(asset.midfoot, Float32Array, 'foot.midfoot');
  const tintDistance = decodeTypedSurfaceData(asset.tintDistance, Float32Array, 'foot.tintDistance');
  const stride = 25;
  const vertexCount = vertices.length / stride;
  if (!Number.isInteger(vertexCount) || tintDistance.length !== vertexCount
      || chart.length !== 3 * 128 * 27 || midfoot.length !== 20 * 128 * stride
      || asset.nails !== asset.seam + 128 || !Array.isArray(asset.plates)
      || asset.plates.length !== 5) {
    throw new Error('The provided body foot payload failed its geometry contract checks.');
  }

  const center = evaluator.centerline(0, side);
  const bodyLift = height => height + (side < 0 ? 0.018 : 0)
    * smooth(FOOT_BASELINE + 0.035, 0.18, height);
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const nailChart = new Float32Array(vertexCount * 4);
  const jointChart = new Float32Array(vertexCount * 2);
  const nativeFoot = new Float32Array(vertexCount * 3);
  const reliefChart = new Float32Array(vertexCount * 4);
  const rim = new Uint16Array(128);
  const sourceLegPositions = legGeometry.getAttribute('position').array;
  const row = 27;
  const rowWidth = 129;

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertex * stride;
    const sourceX = vertices[offset];
    const sourceY = vertices[offset + 1];
    const sourceZ = vertices[offset + 2];
    const positionOffset = vertex * 3;
    positions[positionOffset] = center.x + side * sourceX;
    positions[positionOffset + 1] = bodyLift(sourceY);
    positions[positionOffset + 2] = center.z + sourceZ;

    if (vertex >= asset.seam && vertex < asset.nails) {
      const column = (128 * 1.5 + side * (vertex - asset.seam) + 128) % 128;
      const rowVertex = row * rowWidth + column;
      const rowOffset = rowVertex * 3;
      rim[vertex - asset.seam] = rowVertex;
      positions[positionOffset] = sourceLegPositions[rowOffset];
      positions[positionOffset + 1] = sourceLegPositions[rowOffset + 1];
      positions[positionOffset + 2] = sourceLegPositions[rowOffset + 2];
    }

    const angle = Math.atan2((sourceX - 0.014) / 0.16, (sourceY + 0.46) / 0.08);
    uvs[vertex * 2] = 0.5 + side * angle / TAU;
    uvs[vertex * 2 + 1] = tintDistance[vertex] / HEIGHT;
    nailChart.set(vertices.subarray(offset + 3, offset + 7), vertex * 4);
    jointChart.set(vertices.subarray(offset + 7, offset + 9), vertex * 2);
    nativeFoot[vertex * 3] = vertices[offset + 9];
    nativeFoot[vertex * 3 + 1] = vertices[offset + 10] * smooth(0.415, 0.485, sourceZ);
    nativeFoot[vertex * 3 + 2] = vertices[offset + 11] * smooth(0.413, 0.463, sourceZ);
    reliefChart.set(vertices.subarray(offset + 12, offset + 16), vertex * 4);
  }

  const triangleIndices = indices.slice();
  if (side < 0) {
    for (let i = 0; i < triangleIndices.length; i += 3) {
      const swap = triangleIndices[i + 1];
      triangleIndices[i + 1] = triangleIndices[i + 2];
      triangleIndices[i + 2] = swap;
    }
  }

  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Three.BufferAttribute(uvs, 2));
  geometry.setAttribute('nailChart', new Three.BufferAttribute(nailChart, 4));
  geometry.setAttribute('jointChart', new Three.BufferAttribute(jointChart, 2));
  geometry.setAttribute('nativeFoot', new Three.BufferAttribute(nativeFoot, 3));
  geometry.setAttribute('reliefChart', new Three.BufferAttribute(reliefChart, 4));
  geometry.setIndex(new Three.BufferAttribute(triangleIndices, 1));
  geometry.userData.foot = {
    version: asset.version,
    frame: asset.frame,
    seam: asset.seam,
    plates: asset.plates,
    rim,
    sourceVertexStride: stride,
    tissueLoadChannels: 9
  };
  geometry.userData.bodySurface = {
    kind: 'provided-foot-asset',
    side,
    vertexCount,
    triangleCount: triangleIndices.length / 3
  };
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function remapTorsoAngle(u) {
  const signed = u * 2 - 1;
  const magnitude = Math.abs(signed);
  return Math.sign(signed) * (magnitude < 0.32
    ? magnitude / 0.32 * 0.26
    : 0.26 + (magnitude - 0.32) / 0.68 * (Math.PI - 0.26));
}

function sampleTorsoParameter(config, u, v) {
  const angle = remapTorsoAngle(u);
  const navel = config.navelHeight;
  const lower = config.lowerAbdomenY;
  const upperStart = navel - 0.095;
  const upperEnd = navel + 0.115;
  let height;
  if (v < 0.23) height = lerp(lower, upperStart, v / 0.23);
  else if (v < 0.64) height = lerp(upperStart, upperEnd, (v - 0.23) / 0.41);
  else height = lerp(upperEnd, config.torsoMeshTop, (v - 0.64) / 0.36);
  return {angle, height};
}

function createTorsoGeometry(Three, evaluator) {
  const angularSegments = 168;
  const verticalSegments = 100;
  const {config, sampleTorso} = evaluator;
  const geometry = buildGrid(angularSegments, verticalSegments, (u, v, row, target) => {
    const {angle, height} = sampleTorsoParameter(config, u, v);
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    const section = sampleTorso(height);
    const lateral = section.width * sin;
    const midDepth = 0.5 * (section.front + section.back);
    const halfDepth = 0.5 * (section.front - section.back);
    const navelOffset = height - config.navelHeight;
    const uOffset = lateral - 0.085 * navelOffset;
    const flank = smooth(0.06, 0.89, cos);
    const lower = smooth(config.lowerAbdomenY, config.navelHeight + 0.06, height);
    const magnitude = Math.abs(lateral);
    const k = smooth(-0.115, 0.755, navelOffset);
    const arch = gaussian(navelOffset, 0.315, 0.48);
    const h = 0.025 * gaussian(magnitude, 0.12 + 0.052 * k, 0.125 + 0.03 * k) * arch;
    const q = 0.0065 * gaussian(lateral, 0.004 * Math.sin(5 * height), 0.043)
      * gaussian(navelOffset, 0.365, 0.37);
    const vFold = 0.007 * gaussian(navelOffset, 0.475 + 0.13 * magnitude, 0.04)
      * gaussian(magnitude, 0.16, 0.12);
    const i = 0.021 * gaussian(magnitude, 0.34 + 0.12 * k, 0.128)
      * gaussian(navelOffset, 0.275, 0.39);
    const l = 0.009 * gaussian(magnitude, 0.265 + 0.074 * k, 0.06)
      * gaussian(navelOffset, 0.325, 0.35);
    const contour = 0.016 * gaussian(navelOffset, 0.025, 0.29)
      * gaussian(lateral, 0, 0.28) + h - q - vFold + i - l;
    const bandWidth = 0.015 + 0.008 * smooth(-0.026, 0.021, navelOffset);
    const waistIndent = 0.026 * gaussian(uOffset, 0, 0.032)
      * gaussian(navelOffset, 0, 0.049)
      + 0.023 * gaussian(uOffset, 0, bandWidth)
        * Math.exp(-Math.pow((navelOffset - 0.005) / 0.029, 4));
    const lowerRidge = 0.026 - 0.009 * (uOffset / 0.03) ** 2 + 0.07 * uOffset;
    const rightFold = 0.01 * gaussian(uOffset, 0.001, 0.031)
      * gaussian(navelOffset, lowerRidge, 0.0085);
    const leftFold = 0.01 * gaussian(uOffset, -0.002, 0.012)
      * gaussian(navelOffset, -0.014, 0.014);
    return target.set(
      lateral,
      height,
      midDepth + halfDepth * cos + flank * (lower * contour - waistIndent + rightFold + leftFold)
    );
  });

  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  const heightAboveBand = new Float32Array(position.count);
  for (let row = 0; row <= verticalSegments; row++) {
    for (let column = 0; column <= angularSegments; column++) {
      const index = row * (angularSegments + 1) + column;
      const {angle, height} = sampleTorsoParameter(config, column / angularSegments, row / verticalSegments);
      const sourceLateral = position.getX(index);
      const sourceDepth = position.getZ(index);
      const radial = Math.hypot(sourceLateral, sourceDepth);
      heightAboveBand[index] = height - (config.dressCenterZ + radial * 0.025);
      uv.setXY(index, 0.5 + angle / TAU, (height - config.lowerAbdomenY) / 1.72);
    }
  }
  geometry.setAttribute('heightAboveBand', new Three.BufferAttribute(heightAboveBand, 1));
  geometry.userData.grid = {nx: 169, ny: 101, nz: 1, step: 0.04};
  geometry.name = 'Parametric upper torso · 168 × 100';
  geometry.userData.bodySurface = {
    kind: 'upper-torso',
    angularSegments,
    verticalSegments,
    sourceSurface: 'Af + gn',
    uvMapping: 'source torso-angle remap and vertical section interpolation'
  };
  return sourceToStudio(geometry);
}

function createPelvisGeometry(Three, evaluator) {
  const {sampleTorso, samplePelvis} = evaluator;
  const geometry = buildGrid(168, 22, (u, v, row, target) => {
    const height = HEIGHT + (evaluator.config.lowerAbdomenY - HEIGHT) * v;
    const remappedAngle = angle => {
      const signed = angle * 2 - 1;
      const magnitude = Math.abs(signed);
      return Math.sign(signed) * (magnitude < 0.32
        ? magnitude / 0.32 * 0.26
        : 0.26 + (magnitude - 0.32) / 0.68 * (Math.PI - 0.26));
    };
    const angle = lerp((u - 0.5) * TAU, remappedAngle(u), v);
    const dimensions = sampleTorso(height);
    return target.copy(samplePelvis(height, Math.sin(angle), Math.cos(angle), dimensions));
  });
  geometry.name = 'Parametric waist surface';
  geometry.userData.grid = {nx: 169, ny: 23, nz: 1, step: 0.04};
  geometry.userData.surfaceGenerator = 'parametric Hermite torso sections';
  geometry.userData.parametric = {kind: 'waist-surface', angularSegments: 168, verticalSegments: 22};
  return sourceToStudio(geometry);
}

/**
 * Share normals at the bridge/leg attachment vertices so the separate meshes
 * shade as one continuous skin surface. Positions remain untouched.
 */
function stitchBridgeBoundaryNormals(bridgeGeometry, legGeometries, transverseSegments) {
  if (!Array.isArray(legGeometries) || legGeometries.length !== 2) return;
  const bridgePosition = bridgeGeometry.getAttribute('position');
  const bridgeNormal = bridgeGeometry.getAttribute('normal');
  const columns = transverseSegments + 1;
  const rows = Math.floor(bridgePosition.count / columns);

  for (let row = 0; row < rows; row++) {
    for (let edge = 0; edge < 2; edge++) {
      const bridgeIndex = row * columns + (edge === 0 ? 0 : transverseSegments);
      const x = bridgePosition.getX(bridgeIndex);
      const y = bridgePosition.getY(bridgeIndex);
      const z = bridgePosition.getZ(bridgeIndex);
      let legGeometry = null;
      let legNormal = null;
      let nearest = -1;
      let nearestDistanceSq = Infinity;

      for (const candidate of legGeometries) {
        const candidatePosition = candidate.getAttribute('position');
        for (let i = 0; i < candidatePosition.count; i++) {
          const dx = candidatePosition.getX(i) - x;
          const dy = candidatePosition.getY(i) - y;
          const dz = candidatePosition.getZ(i) - z;
          const distanceSq = dx * dx + dy * dy + dz * dz;
          if (distanceSq < nearestDistanceSq) {
            nearestDistanceSq = distanceSq;
            nearest = i;
            legGeometry = candidate;
            legNormal = candidate.getAttribute('normal');
          }
        }
      }

      if (nearest < 0 || nearestDistanceSq > 1e-8) {
        throw new Error('Inner bridge boundary no longer matches either provided leg edge.');
      }
      let bx = bridgeNormal.getX(bridgeIndex);
      let by = bridgeNormal.getY(bridgeIndex);
      let bz = bridgeNormal.getZ(bridgeIndex);
      let lx = legNormal.getX(nearest);
      let ly = legNormal.getY(nearest);
      let lz = legNormal.getZ(nearest);
      const direction = bx * lx + by * ly + bz * lz < 0 ? -1 : 1;
      const nx = bx + direction * lx;
      const ny = by + direction * ly;
      const nz = bz + direction * lz;
      const length = Math.hypot(nx, ny, nz) || 1;
      const normal = [nx / length, ny / length, nz / length];
      bridgeNormal.setXYZ(bridgeIndex, normal[0], normal[1], normal[2]);
      legNormal.setXYZ(nearest, normal[0], normal[1], normal[2]);
    }
  }

  bridgeNormal.needsUpdate = true;
  for (const geometry of legGeometries) {
    geometry.getAttribute('normal').needsUpdate = true;
  }
}


const BRIDGE_SEAM_CURVATURE_BLEND_COLUMNS = 40;

function buildBridgeLegAdjacency(geometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.index && geometry.index.array;
  if (!index) throw new Error('Bridge seam curvature requires indexed leg geometry.');
  const neighbors = Array.from({length: position.count}, () => new Set());
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    neighbors[a].add(b); neighbors[a].add(c);
    neighbors[b].add(a); neighbors[b].add(c);
    neighbors[c].add(a); neighbors[c].add(b);
  }
  return neighbors.map(values => Array.from(values));
}

function collectBridgeLegNeighborhood(adjacency, start, maximumDepth = 2) {
  const depth = new Int8Array(adjacency.length).fill(-1);
  const queue = [start];
  depth[start] = 0;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    if (depth[current] >= maximumDepth) continue;
    for (const next of adjacency[current]) {
      if (depth[next] >= 0) continue;
      depth[next] = depth[current] + 1;
      queue.push(next);
    }
  }
  return queue.slice(1);
}

function solveBridgeLeastSquares(matrix, vector) {
  const size = vector.length;
  const rows = matrix.map((line, i) => [...line, vector[i]]);
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    }
    if (Math.abs(rows[pivot][column]) < 1e-13) return null;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const divisor = rows[column][column];
    for (let k = column; k <= size; k++) rows[column][k] /= divisor;
    for (let row = 0; row < size; row++) {
      if (row === column) continue;
      const factor = rows[row][column];
      for (let k = column; k <= size; k++) rows[row][k] -= factor * rows[column][k];
    }
  }
  return rows.map(row => row[size]);
}

/** Fit a local quadratic Monge patch to the leg-shell neighborhood. */
function fitBridgeLegCurvature(geometry, adjacency, vertexIndex, origin, normal, tangentAlong, tangentAcross) {
  const position = geometry.getAttribute('position');
  const vertices = collectBridgeLegNeighborhood(adjacency, vertexIndex, 2);
  const samples = [];
  let scale = 0;
  for (const index of vertices) {
    const dx = position.getX(index) - origin[0];
    const dy = position.getY(index) - origin[1];
    const dz = position.getZ(index) - origin[2];
    const x = dx * tangentAlong[0] + dy * tangentAlong[1] + dz * tangentAlong[2];
    const y = dx * tangentAcross[0] + dy * tangentAcross[1] + dz * tangentAcross[2];
    const h = dx * normal[0] + dy * normal[1] + dz * normal[2];
    const radius = Math.hypot(x, y);
    if (radius < 1e-7) continue;
    scale = Math.max(scale, radius);
    samples.push({x, y, h});
  }
  if (samples.length < 6 || scale < 1e-5) return null;

  const matrix = Array.from({length: 5}, () => new Array(5).fill(0));
  const vector = new Array(5).fill(0);
  const normalized = [];
  for (const sample of samples) {
    const x = sample.x / scale, y = sample.y / scale, h = sample.h / scale;
    const feature = [x, y, 0.5 * x * x, x * y, 0.5 * y * y];
    normalized.push({feature, h});
    for (let i = 0; i < 5; i++) {
      vector[i] += feature[i] * h;
      for (let j = 0; j < 5; j++) matrix[i][j] += feature[i] * feature[j];
    }
  }
  const trace = matrix.reduce((sum, line, i) => sum + line[i], 0);
  const regularizer = Math.max(1e-12, trace * 1e-10);
  for (let i = 0; i < 5; i++) matrix[i][i] += regularizer;
  const coefficients = solveBridgeLeastSquares(matrix, vector);
  if (!coefficients || !coefficients.every(Number.isFinite)) return null;

  let squaredError = 0;
  for (const sample of normalized) {
    const predicted = sample.feature.reduce((sum, value, i) => sum + value * coefficients[i], 0);
    squaredError += (sample.h - predicted) ** 2;
  }
  return {
    kAlong: coefficients[2] / scale,
    kCross: coefficients[3] / scale,
    kAcross: coefficients[4] / scale,
    rmsMeters: scale * Math.sqrt(squaredError / normalized.length),
    sampleCount: normalized.length
  };
}

function nearestBridgeLegVertex(legGeometries, x, y, z) {
  let best = {geometry: null, legIndex: -1, index: -1, distanceSq: Infinity};
  for (let legIndex = 0; legIndex < legGeometries.length; legIndex++) {
    const geometry = legGeometries[legIndex];
    const position = geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      const dx = position.getX(i) - x, dy = position.getY(i) - y, dz = position.getZ(i) - z;
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq < best.distanceSq) best = {geometry, legIndex, index: i, distanceSq};
    }
  }
  return best;
}

function bridgeUnitVector(x, y, z) {
  const length = Math.hypot(x, y, z);
  return length > 1e-8 ? [x / length, y / length, z / length] : null;
}

function fitBridgeAcrossCurvature(position, base, inwardStep, reach, normal, tangentAcross) {
  const count = Math.min(12, reach);
  const samples = [];
  let scale = 0;
  for (let column = 1; column <= count; column++) {
    const index = base + inwardStep * column;
    const dx = position.getX(index) - position.getX(base);
    const dy = position.getY(index) - position.getY(base);
    const dz = position.getZ(index) - position.getZ(base);
    const across = dx * tangentAcross[0] + dy * tangentAcross[1] + dz * tangentAcross[2];
    const height = dx * normal[0] + dy * normal[1] + dz * normal[2];
    scale = Math.max(scale, Math.abs(across));
    samples.push({across, height});
  }
  if (samples.length < 3 || scale < 1e-7) return null;

  let aa = 0, ab = 0, bb = 0, ay = 0, by = 0;
  for (const sample of samples) {
    const x = sample.across / scale;
    const f1 = x;
    const f2 = 0.5 * x * x;
    const y = sample.height / scale;
    aa += f1 * f1;
    ab += f1 * f2;
    bb += f2 * f2;
    ay += f1 * y;
    by += f2 * y;
  }
  const determinant = aa * bb - ab * ab;
  if (Math.abs(determinant) < 1e-12) return null;
  const slope = (ay * bb - by * ab) / determinant;
  const scaledCurvature = (by * aa - ay * ab) / determinant;
  return {slope, curvaturePerMeter: scaledCurvature / scale, sampleCount: samples.length};
}

/**
 * Match each bridge edge to a second-order continuation of its own leg shell.
 * Boundary positions remain fixed. The fitted local curvature establishes the
 * departure shape; a smoothstep returns to the original bridge profile.
 */
function matchBridgeSeamCurvature(bridgeGeometry, legGeometries, transverseSegments, skipRows) {
  const position = bridgeGeometry.getAttribute('position');
  const columns = transverseSegments + 1;
  const rows = Math.floor(position.count / columns);
  const reach = Math.min(BRIDGE_SEAM_CURVATURE_BLEND_COLUMNS, Math.floor(transverseSegments / 2) - 1);
  const adjacency = legGeometries.map(buildBridgeLegAdjacency);
  const edgeSamples = [[], []];
  const perLeg = legGeometries.map(() => ({
    samples: 0, maximumPositionGapMeters: 0,
    maximumTangentPlaneDeviationDegrees: 0,
    maximumCurvatureDeviationPerMeter: 0,
    maximumCurvatureFitRmsMeters: 0
  }));
  let maximumCorrectionMeters = 0, maximumPositionGapMeters = 0;
  let maximumTangentPlaneDeviationDegrees = 0;
  let maximumCurvatureDeviationPerMeter = 0, maximumCurvatureFitRmsMeters = 0;
  let curvatureFitFallbackRows = 0;
  const pointAt = index => [position.getX(index), position.getY(index), position.getZ(index)];

  for (let row = 0; row < rows; row++) {
    if (skipRows.has(row)) continue;

    for (let edge = 0; edge < 2; edge++) {
      const base = row * columns + (edge === 0 ? 0 : transverseSegments);
      const inwardStep = edge === 0 ? 1 : -1;
      const origin = pointAt(base);
      const hit = nearestBridgeLegVertex(legGeometries, origin[0], origin[1], origin[2]);
      const gap = Math.sqrt(hit.distanceSq);
      if (hit.index < 0 || gap > 1e-4) {
        throw new Error('Inner bridge boundary no longer matches its provided leg edge (row '
          + row + ', edge ' + edge + ', gap ' + gap + ' m).');
      }
      const legNormalAttribute = hit.geometry.getAttribute('normal');
      const normal = bridgeUnitVector(
        legNormalAttribute.getX(hit.index), legNormalAttribute.getY(hit.index), legNormalAttribute.getZ(hit.index));
      if (!normal) throw new Error('Invalid leg normal at inner bridge seam row ' + row + '.');

      let beforeRow = -1, afterRow = -1;
      for (let distance = 1; distance <= 4; distance++) {
        if (beforeRow < 0 && row - distance >= 0 && !skipRows.has(row - distance)) beforeRow = row - distance;
        if (afterRow < 0 && row + distance < rows && !skipRows.has(row + distance)) afterRow = row + distance;
      }
      let alongX = 0, alongY = 0, alongZ = 0;
      if (beforeRow >= 0 && afterRow >= 0) {
        const before = pointAt(beforeRow * columns + (edge === 0 ? 0 : transverseSegments));
        const after = pointAt(afterRow * columns + (edge === 0 ? 0 : transverseSegments));
        alongX = after[0] - before[0]; alongY = after[1] - before[1]; alongZ = after[2] - before[2];
      } else if (afterRow >= 0) {
        const after = pointAt(afterRow * columns + (edge === 0 ? 0 : transverseSegments));
        alongX = after[0] - origin[0]; alongY = after[1] - origin[1]; alongZ = after[2] - origin[2];
      } else if (beforeRow >= 0) {
        const before = pointAt(beforeRow * columns + (edge === 0 ? 0 : transverseSegments));
        alongX = origin[0] - before[0]; alongY = origin[1] - before[1]; alongZ = origin[2] - before[2];
      }
      const alongNormal = alongX * normal[0] + alongY * normal[1] + alongZ * normal[2];
      const tangentAlong = bridgeUnitVector(
        alongX - alongNormal * normal[0],
        alongY - alongNormal * normal[1],
        alongZ - alongNormal * normal[2]);
      if (!tangentAlong) { curvatureFitFallbackRows++; continue; }
      const tangentAcross = bridgeUnitVector(
        normal[1] * tangentAlong[2] - normal[2] * tangentAlong[1],
        normal[2] * tangentAlong[0] - normal[0] * tangentAlong[2],
        normal[0] * tangentAlong[1] - normal[1] * tangentAlong[0]);
      if (!tangentAcross) { curvatureFitFallbackRows++; continue; }

      const probeColumn = Math.min(8, reach);
      const probePoint = pointAt(base + inwardStep * probeColumn);
      const probeSpan = Math.hypot(
        probePoint[0] - origin[0],
        probePoint[1] - origin[1],
        probePoint[2] - origin[2]
      );
      const correctionReach = probeSpan < 2e-5 ? Math.min(reach, 8) : reach;

      const fitted = fitBridgeLegCurvature(
        hit.geometry, adjacency[hit.legIndex], hit.index, origin, normal, tangentAlong, tangentAcross);
      if (!fitted) curvatureFitFallbackRows++;
      const curvature = fitted ? [fitted.kAlong, fitted.kCross, fitted.kAcross] : [0, 0, 0];
      const fitRms = fitted ? fitted.rmsMeters : null;

      for (let column = 1; column <= correctionReach; column++) {
        const index = base + inwardStep * column;
        const dx = position.getX(index) - origin[0];
        const dy = position.getY(index) - origin[1];
        const dz = position.getZ(index) - origin[2];
        const x = dx * tangentAlong[0] + dy * tangentAlong[1] + dz * tangentAlong[2];
        const y = dx * tangentAcross[0] + dy * tangentAcross[1] + dz * tangentAcross[2];
        const height = dx * normal[0] + dy * normal[1] + dz * normal[2];
        const targetHeight = 0.5 * (
          curvature[0] * x * x + 2 * curvature[1] * x * y + curvature[2] * y * y);
        const t = column / correctionReach, ease = t * t * t * (t * (t * 6 - 15) + 10);
        const correctedHeight = targetHeight + ease * (height - targetHeight);
        const correction = correctedHeight - height;
        if (correction !== 0) {
          position.setXYZ(index,
            position.getX(index) + correction * normal[0],
            position.getY(index) + correction * normal[1],
            position.getZ(index) + correction * normal[2]);
        }
        maximumCorrectionMeters = Math.max(maximumCorrectionMeters, Math.abs(correction));
      }

      const first = pointAt(base + inwardStep);
      const firstDelta = first.map((value, axis) => value - origin[axis]);
      const firstLength = Math.hypot(...firstDelta) || 1;
      const tangentAngle = Math.asin(Math.min(1, Math.abs(
        firstDelta[0] * normal[0] + firstDelta[1] * normal[1] + firstDelta[2] * normal[2]) / firstLength))
        * 180 / Math.PI;
      const bridgeAcrossFit = fitBridgeAcrossCurvature(
        position, base, inwardStep, correctionReach, normal, tangentAcross);
      const curvatureDeviation = bridgeAcrossFit
        ? Math.abs(bridgeAcrossFit.curvaturePerMeter - curvature[2])
        : NaN;

      const legMetrics = perLeg[hit.legIndex];
      legMetrics.samples++;
      legMetrics.maximumPositionGapMeters = Math.max(legMetrics.maximumPositionGapMeters, gap);
      legMetrics.maximumTangentPlaneDeviationDegrees = Math.max(
        legMetrics.maximumTangentPlaneDeviationDegrees, tangentAngle);
      if (Number.isFinite(curvatureDeviation)) {
        legMetrics.maximumCurvatureDeviationPerMeter = Math.max(
          legMetrics.maximumCurvatureDeviationPerMeter, curvatureDeviation);
        maximumCurvatureDeviationPerMeter = Math.max(maximumCurvatureDeviationPerMeter, curvatureDeviation);
      }
      if (fitRms !== null) {
        legMetrics.maximumCurvatureFitRmsMeters = Math.max(
          legMetrics.maximumCurvatureFitRmsMeters, fitRms);
        maximumCurvatureFitRmsMeters = Math.max(maximumCurvatureFitRmsMeters, fitRms);
      }
      maximumPositionGapMeters = Math.max(maximumPositionGapMeters, gap);
      maximumTangentPlaneDeviationDegrees = Math.max(maximumTangentPlaneDeviationDegrees, tangentAngle);

      edgeSamples[edge].push({
        row, legIndex: hit.legIndex, legVertexIndex: hit.index,
        positionGapMeters: gap, legNormal: normal, tangentAlong, tangentAcross,
        curvature,
        legAcrossCurvaturePerMeter: curvature[2],
        bridgeAcrossCurvaturePerMeter: bridgeAcrossFit?.curvaturePerMeter ?? null,
        bridgeAcrossSlope: bridgeAcrossFit?.slope ?? null,
        curvatureDeviationPerMeter: Number.isFinite(curvatureDeviation) ? curvatureDeviation : null,
        curvatureFitRmsMeters: fitRms,
        curvatureFitSampleCount: fitted ? fitted.sampleCount : 0
      });
    }
  }
  position.needsUpdate = true;
  return {
    model: 'per-leg quadratic curvature continuation with smoothstep return to the original bridge profile; boundary positions fixed; no added groove or leg-side normal falloff',
    blendColumns: reach,
    maximumPositionGapMeters,
    maximumTangentPlaneDeviationDegrees,
    maximumCurvatureDeviationPerMeter,
    maximumCurvatureFitRmsMeters,
    maximumCorrectionMeters,
    curvatureFitFallbackRows,
    perLeg,
    edgeSamples
  };
}


/**
 * The two leg shells are open on their inner side above the wedge start row.
 * This refined strip bridges them from the front, under the body and up the back.
 */
/**
 * Weld adjacent, numerically coincident samples along bridge rows.
 * Seam curvature correction can bring terminal Float32 vertices together
 * even when their original grid indices were distinct.
 */
function weldNearDuplicateBridgeRowVertices(
  geometry, transverseSegments, toleranceMeters, minimumTriangleArea
) {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const columns = transverseSegments + 1;

  if (!position || !index || position.count % columns !== 0) {
    throw new Error('Invalid bridge geometry for terminal vertex welding.');
  }

  const remap = new Uint32Array(position.count);
  const toleranceSquared = toleranceMeters * toleranceMeters;
  let weldedVertices = 0;

  for (let row = 0; row < position.count / columns; row++) {
    const start = row * columns;

    for (let column = 0; column < columns; column++) {
      const current = start + column;

      if (column === 0) {
        remap[current] = current;
        continue;
      }

      const previous = remap[current - 1];
      const dx = position.getX(current) - position.getX(previous);
      const dy = position.getY(current) - position.getY(previous);
      const dz = position.getZ(current) - position.getZ(previous);

      if (dx * dx + dy * dy + dz * dz <= toleranceSquared) {
        if (column === columns - 1 && previous !== start) {
          // The attachment vertex survives: move the cluster onto it.
          for (let v = start; v < current; v++) {
            if (remap[v] === previous) remap[v] = current;
          }
          remap[current] = current;
        } else {
          remap[current] = previous;
        }
        weldedVertices++;
      } else {
        remap[current] = current;
      }
    }
  }

  const source = index.array;
  const valid = [];
  let removedDegenerateTriangles = 0;

  for (let i = 0; i < source.length; i += 3) {
    const a = remap[source[i]];
    const b = remap[source[i + 1]];
    const c = remap[source[i + 2]];

    if (a === b || b === c || c === a) {
      removedDegenerateTriangles++;
      continue;
    }

    const abx = position.getX(b) - position.getX(a);
    const aby = position.getY(b) - position.getY(a);
    const abz = position.getZ(b) - position.getZ(a);
    const acx = position.getX(c) - position.getX(a);
    const acy = position.getY(c) - position.getY(a);
    const acz = position.getZ(c) - position.getZ(a);

    const area = 0.5 * Math.hypot(
      aby * acz - abz * acy,
      abz * acx - abx * acz,
      abx * acy - aby * acx
    );

    if (area <= minimumTriangleArea) {
      console.error('[bridge-weld-debug]', JSON.stringify({
        triangle: i / 3,
        source: [source[i], source[i + 1], source[i + 2]],
        remapped: [a, b, c],
        grid: [a, b, c].map(vertex => ({
          row: Math.floor(vertex / columns),
          column: vertex % columns
        })),
        positions: [a, b, c].map(vertex => [
          position.getX(vertex),
          position.getY(vertex),
          position.getZ(vertex)
        ]),
        area
      }));
      throw new Error(
        'Seam correction created a non-weldable degenerate bridge triangle '
        + (i / 3) + ': ' + area + ' m².'
      );
    }

    valid.push(a, b, c);
  }

  geometry.setIndex(valid);

  return {
    remap,
    weldedVertices,
    removedDegenerateTriangles
  };
}

/**
 * Vault the bridge across its width, so it curves up from each thigh instead of
 * turning a sharp corner into a flat strip. The edge columns, shared with the
 * legs, keep their positions and normals.
 */
function roundBridge(geometry, columns) {
  const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
  const rows = position.count / columns, before = normal.array.slice();
  for (let row = 0; row < rows; row++) {
    const first = row * columns, last = first + columns - 1;
    const half = Math.hypot(position.getX(last) - position.getX(first),
      position.getY(last) - position.getY(first)) / 2;
    for (let column = 1; column < columns - 1; column++) {
      const u = 2 * column / (columns - 1) - 1;
      position.setZ(first + column, position.getZ(first + column) + 0.2 * half * (1 - u * u));
    }
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  for (let row = 0; row < rows; row++) {
    for (const v of [row * columns, row * columns + columns - 1]) {
      normal.array.set(before.subarray(v * 3, v * 3 + 3), v * 3);
    }
  }
  normal.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function createInnerBridgeGeometry(Three, evaluator, legGeometries) {
  const {surface, openingAt, rowMap, rowEase, edgeOffset, startRow, mirrorRow} = evaluator;
  const point = (angle, side, height) => surface(
    0.5 + Math.atan2(side * Math.cos(angle), Math.sin(angle)) / TAU, height / HEIGHT, side);

  // Direction in the source YZ plane along which the strip bulges.
  const bulgeDirection = (angle, height) => {
    const sign = Math.sin(angle) > 0 ? 1 : -1;
    const magnitude = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));
    const at = (a, h) => point(a, 1, h);
    const step = 0.0015;
    const onEdge = magnitude >= ANGULAR_LIMIT - 1e-5 && Math.abs(height - openingAt(angle)) < 2e-4;
    let tangent;
    if (onEdge && sign > 0 && magnitude < ANGULAR_LIMIT + 1e-5) {
      tangent = at(angle + step, openingAt(angle + step)).sub(at(angle, height + step));
    } else if (onEdge) {
      tangent = at(angle + step, openingAt(angle + step)).sub(at(angle - step, openingAt(angle - step)));
    } else {
      tangent = at(angle, height - step * sign).sub(at(angle, height + step * sign));
    }
    const length = Math.hypot(tangent.y, tangent.z) || 1;
    return [tangent.z / length, -tangent.y / length];
  };

  const section = (angle, height) => {
    const [ny, nz] = bulgeDirection(angle, height);
    const a = point(angle, -1, height);
    const b = point(angle, 1, height);
    const width = b.x - a.x;
    const inside = smooth(0.72, 0.97, -Math.cos(angle));
    const u = 0.5 + Math.atan2(Math.cos(angle), Math.sin(angle)) / TAU;
    const e = 0.001;
    const along = surface(u + e, height / HEIGHT, 1).sub(surface(u - e, height / HEIGHT, 1));
    const up = surface(u, (height + e) / HEIGHT, 1).sub(surface(u, (height - e) / HEIGHT, 1));
    const normal = along.cross(up).normalize();
    const slope = normal.x / Math.max(0.2, normal.y * ny + normal.z * nz);
    // Allow slightly more normal excursion so adductor/groove contours read
    // clearly without the bridge ballooning outward.
    const limit = lerp(0.68, 0.28, smooth(-0.58, 0.48, nz)) + 0.60 * gaussian(nz, 0, 0.43);
    const bow = 0.12 * width * limit * Math.tanh(slope / limit) * (1 - 0.14 * inside);
    const relief = 0 * (1 - inside) * smooth(0.022, 0.087, width)
      * smooth(-0.17, -0.03, a.z) * (1 - smooth(3.29, 3.51, a.y));
    return {a, b, ny, nz, width, bow, relief, inside, height, angle};
  };

  const edge = (angle, row) => section(angle, rowEase(rowMap(row) * HEIGHT, edgeOffset(angle, 1)));
  const sections = [];
  for (let row = mirrorRow; row > startRow; row--) sections.push(edge(ANGULAR_LIMIT, row));
  const under = ANGULAR_SEGMENTS / 4;
  for (let i = 0; i <= under; i++) {
    const angle = ANGULAR_LIMIT + (TAU - 2 * ANGULAR_LIMIT) * (i / under);
    sections.push(section(angle, openingAt(angle)));
  }
  for (let row = startRow + 1; row <= mirrorRow; row++) sections.push(edge(-ANGULAR_LIMIT, row));

  // The lowerCenter fork is the lowest bridge section. The frontCenterTransition carry profile
  // is anchored to it, so the table stays in physical centimetres above the
  // fork even if the leg-opening tables are later refitted.
  const forkHeight = sections.reduce(
    (minimum, section) => Math.min(minimum, section.height), Infinity);
  // Signed arc position around the fork pole for every section: negative along
  // the anterior strip (front wedge rows and front under-arc), zero at the
  // pole, positive through the posterior section.
  const sectionFrontArc = sections.map(section =>
    Math.atan2(Math.sin(section.angle - Math.PI), Math.cos(section.angle - Math.PI)));
  // Per-section carry magnitude: the measured height profile gated to the
  // anterior strip. Both factors are row-quantised, so adjacent sections could
  // otherwise step by more than a millimetre of carry and crease the strip.
  // A [1 4 6 4 1]/16 average across neighbouring sections keeps the field
  // smooth between rows; the per-vertex edge fade below still vanishes on
  // collapsed pole rows, so the blur cannot un-collapse them.
  const sectionCarryCm = sections.map((section, row) =>
    sampleReferenceProfile(FRONT_CENTER_CARRY_PROFILE_CM,
      (section.height - forkHeight) / REFERENCE_CM)
    * (1 - smooth(0.04 * Math.PI, 0.16 * Math.PI, sectionFrontArc[row])));
  const smoothedSectionCarryCm = sectionCarryCm.map((value, row) => {
    if (value <= 0) return 0; // keep the blur inside the table's active band
    const at = offset => sectionCarryCm[clamp(row + offset, 0, sectionCarryCm.length - 1)];
    return (at(-2) + 4 * at(-1) + 6 * value + 4 * at(1) + at(2)) / 16;
  });

  // RearPelvic detail anchor: physical rearward arc distance from the fork
  // pole along the strip's section centres (negative on the anterior
  // side). Like the carry's height table this keeps the rear section windows
  // in centimetres from the anatomical fork even if the leg-opening tables
  // are later refitted.
  const forkRow = sections.reduce(
    (minimum, section, row) => (section.height < sections[minimum].height ? row : minimum), 0);
  const sectionCentre = row => sections[row].a.clone().lerp(sections[row].b, 0.5);
  const sectionRearArcCm = new Array(sections.length);
  sectionRearArcCm[forkRow] = 0;
  for (let row = forkRow + 1; row < sections.length; row++) {
    sectionRearArcCm[row] = sectionRearArcCm[row - 1]
      + sectionCentre(row).distanceTo(sectionCentre(row - 1)) / REFERENCE_CM;
  }
  for (let row = forkRow - 1; row >= 0; row--) {
    sectionRearArcCm[row] = sectionRearArcCm[row + 1]
      - sectionCentre(row).distanceTo(sectionCentre(row + 1)) / REFERENCE_CM;
  }

  // Per-section rear surface relief windows. Each window is [1 4 6 4 1]/16
  // blurred across sections (the chain is row-quantised, same treatment as
  // the carry), then masked rear-only — exactly zero through the pole and
  // the whole anterior strip — and trimmed past the posterior transition so the
  // detail is confined to the rear pelvic transition, not merely asymptotic there.
  const rearPelvicWindows = sections.map((section, row) => {
    const arc = sectionRearArcCm[row];
    return {
      dome: REAR_PELVIC_DETAIL_CM.dome.amplitude
        * gaussian(arc, REAR_PELVIC_DETAIL_CM.dome.arc, REAR_PELVIC_DETAIL_CM.dome.arcWidth),
      hollows: -REAR_PELVIC_DETAIL_CM.pairedRearRecesses.amplitude
        * gaussian(arc, REAR_PELVIC_DETAIL_CM.pairedRearRecesses.arc, REAR_PELVIC_DETAIL_CM.pairedRearRecesses.arcWidth),
      fossae: -REAR_PELVIC_DETAIL_CM.outerRearRecesses.amplitude
        * gaussian(arc, REAR_PELVIC_DETAIL_CM.outerRearRecesses.arc, REAR_PELVIC_DETAIL_CM.outerRearRecesses.arcWidth),
      posteriorDip: -REAR_PELVIC_DETAIL_CM.posteriorDip.amplitude
        * gaussian(arc, REAR_PELVIC_DETAIL_CM.posteriorDip.arc, REAR_PELVIC_DETAIL_CM.posteriorDip.arcWidth),
      perinealPlateau: REAR_PELVIC_DETAIL_CM.perinealPlateau.amplitude
        * gaussian(arc, REAR_PELVIC_DETAIL_CM.perinealPlateau.arc,
          REAR_PELVIC_DETAIL_CM.perinealPlateau.arcWidth),
      centerlineSeam: REAR_PELVIC_DETAIL_CM.centerlineSeam.amplitude
        * smooth(REAR_PELVIC_DETAIL_CM.centerlineSeam.arcFrom, REAR_PELVIC_DETAIL_CM.centerlineSeam.arcFrom + 1.0, arc)
        * (1 - smooth(REAR_PELVIC_DETAIL_CM.centerlineSeam.arcTo - 1.2, REAR_PELVIC_DETAIL_CM.centerlineSeam.arcTo, arc))
    };
  });
  const blurRearPelvicWindow = key => rearPelvicWindows.map((window, row) => {
    const at = offset => rearPelvicWindows[clamp(row + offset, 0, rearPelvicWindows.length - 1)][key];
    return (at(-2) + 4 * at(-1) + 6 * window[key] + 4 * at(1) + at(2)) / 16
      * smooth(0.005 * Math.PI, 0.05 * Math.PI, sectionFrontArc[row])
      * (1 - smooth(5.0, 5.8, sectionRearArcCm[row]));
  });
  const sectionDomeCm = blurRearPelvicWindow('dome');
  const sectionRearPelvicHollowCm = blurRearPelvicWindow('hollows');
  const sectionOuterRearRecessCm = blurRearPelvicWindow('fossae');
  const sectionPosteriorDipCm = blurRearPelvicWindow('posteriorDip');
  const sectionCenterlineSeamCm = blurRearPelvicWindow('centerlineSeam');
  const sectionPerinealPlateauCm = blurRearPelvicWindow('perinealPlateau');

  // The raw bulge direction flips hard where the strip turns from the
  // under-arc onto the rear wall: the boundary-tangent perpendicular
  // rotates through the tangent degeneracy at that corner, so relief
  // riding it would kink the surface across two sections. Displace the
  // rear surface relief along the five-section average of the bulge
  // directions instead — it equals the raw direction along the slow arcs
  // and rotates smoothly through the turn, pointing along the corner's
  // outer bisector, which is the anatomically outward direction there.
  const sectionOutward = sections.map((section, row) => {
    let y = 0;
    let z = 0;
    for (let offset = -2; offset <= 2; offset++) {
      const at = sections[clamp(row + offset, 0, sections.length - 1)];
      y += at.ny;
      z += at.nz;
    }
    const length = Math.hypot(y, z) || 1;
    return [y / length, z / length];
  });

  let maximumAddedContourDisplacement = 0;
  let maximumCentralBlendDisplacement = 0;
  let maximumLocalizedFeatureDisplacement = 0;
  let maximumCenterGrooveDisplacement = 0;
  let maximumAnteriorFoldDisplacement = 0;
  let maximumOuterMedialFoldDisplacement = 0;
  let maximumInnerMedialFoldDisplacement = 0;
  let maximumMedialGrooveDepth = 0;
  let maximumFrontCenterTransitionCarryDisplacement = 0;
  let maximumAnteriorGroinDisplacement = 0;
  let maximumAnteriorPelvicPadDisplacement = 0;
  let maximumRearPelvicReliefDisplacement = 0;
  let maximumPerinealPlateauDisplacement = 0;
  const bridgeColumns = BRIDGE_TRANSVERSE_SEGMENTS + 1;
  const contourOffsets = new Float32Array(bridgeColumns * sections.length);
  const centralBlendOffsets = new Float32Array(bridgeColumns * sections.length);
  const localizedFeatureOffsets = new Float32Array(bridgeColumns * sections.length);
  const centerGrooveOffsets = new Float32Array(bridgeColumns * sections.length);
  const anteriorFoldOffsets = new Float32Array(bridgeColumns * sections.length);
  const outerMedialFoldOffsets = new Float32Array(bridgeColumns * sections.length);
  const innerMedialFoldOffsets = new Float32Array(bridgeColumns * sections.length);
  const medialGrooveOffsets = new Float32Array(bridgeColumns * sections.length);
  const frontCenterCarryOffsets = new Float32Array(bridgeColumns * sections.length);
  const anteriorGroinOffsets = new Float32Array(bridgeColumns * sections.length);
  const anteriorPelvicPadOffsets = new Float32Array(bridgeColumns * sections.length);
  const rearPelvicOffsets = new Float32Array(bridgeColumns * sections.length);
  const perinealPlateauOffsets = new Float32Array(bridgeColumns * sections.length);
  const geometry = buildGrid(BRIDGE_TRANSVERSE_SEGMENTS, sections.length - 1, (u, v, row, target) => {
    const s = sections[row];
    const arc = 4 * u * (1 - u);
    const edgeEnvelope = arc * arc;

    // Paired adductor masses define the main inner-thigh contours.
    const proximalConvergence = smooth(3.16, 3.46, s.height);
    const adductorCenter = lerp(0.255, 0.315, proximalConvergence);
    const adductorWidth = lerp(0.165, 0.195, proximalConvergence);
    const pairedThighContours = gaussian(u, adductorCenter, adductorWidth)
      + gaussian(u, 1 - adductorCenter, adductorWidth);
    const adductorWindow = smooth(3.02, 3.12, s.height)
      * (1 - smooth(3.46, 3.60, s.height));

    // Shallow central separation, strongest through the proximal transition.
    const midlineGroove = gaussian(u, 0.5, lerp(0.055, 0.09, proximalConvergence));
    const midlineWindow = smooth(3.04, 3.16, s.height)
      * (1 - smooth(3.30, 3.44, s.height));

    // Paired gracilis sweeps track the medial edges of the thigh contours.
    const gracilisCenter = lerp(0.105, 0.135, proximalConvergence);
    const gracilisSweep = gaussian(u, gracilisCenter, 0.065)
      + gaussian(u, 1 - gracilisCenter, 0.065);
    const gracilisWindow = smooth(3.0, 3.14, s.height)
      * (1 - smooth(3.36, 3.52, s.height));

    // A restrained ridge marks the upper tendon transition.
    const tendonBoundary = smooth(3.44, 3.56, s.height)
      * (1 - smooth(3.68, 3.80, s.height));
    const tendonRidge = gaussian(u, 0.25, 0.12) + gaussian(u, 0.75, 0.12);

    const widthSupport = clamp(s.width / 0.18, 0.45, 1);
    const posteriorContour = (
      0.008 * adductorWindow * pairedThighContours
      + 0.0015 * gracilisWindow * gracilisSweep
      - 0.003 * midlineWindow * midlineGroove
      + 0.0015 * tendonBoundary * tendonRidge
    );
    // The anterior wedge needs paired proximal-thigh volumes and a shallow
    // central separation. These are shaped into the bridge itself, not supplied
    // by disconnected surface patches.
    const anteriorGroinWindow = smooth(3.06, 3.16, s.height)
      * (1 - smooth(3.42, 3.56, s.height));
    const anteriorPairedMasses = gaussian(u, 0.27, 0.135)
      + gaussian(u, 0.73, 0.135);
    const anteriorSeparation = gaussian(u, 0.5, 0.055);
    const anteriorGroinContour = SCENE_UNITS_PER_METER
      * anteriorGroinWindow * (0.0045 * anteriorPairedMasses - 0.0008 * anteriorSeparation);
    // Broad central mons volume: lofted into the front bridge so it shares the
    // same topology and motion as the surrounding pelvic and thigh surfaces.
    const anteriorPelvicMoundWindow = gaussian(s.height, 3.49, 0.24)
      * (1 - smooth(3.73, 3.86, s.height));
    const anteriorPelvicMound = SCENE_UNITS_PER_METER
      * 0.010 * anteriorPelvicMoundWindow * gaussian(u, 0.5, 0.27);
    // `inside` is the anterior-facing part of this ring (1 at angle PI,
    // 0 at the posterior midline). Keep all anterior volume on that side.
    const surfaceContour = widthSupport * s.inside
      * (posteriorContour + anteriorGroinContour + anteriorPelvicMound);
    const pelvicBlend = gaussian(s.height, 3.30, 0.26)
      * gaussian(u, 0.5, 0.34);
    const centralBlendOffset = edgeEnvelope * (0.002 * SCENE_UNITS_PER_METER) * pelvicBlend;

    // A narrow, shallow midline centerGroove. It is strongest just above the fork,
    // fades smoothly in height, and vanishes at both bridge attachment edges.
    const centerGrooveWindow = smooth(3.04, 3.15, s.height)
      * (1 - smooth(3.39, 3.53, s.height));
    const centerGrooveGroove = gaussian(u, 0.5, 0.038);
    const centerGrooveOffset = -(0.00055 * SCENE_UNITS_PER_METER)
      * edgeEnvelope * centerGrooveWindow * centerGrooveGroove * s.inside;

    // The narrow medial inner ridge remains on the bridge. The measured
    // outer ridge and its neighbouring recess are evaluated on the paired
    // front-medial leg skins, where the target lateral offsets are available.
    const anteriorFace = s.inside * smooth(-0.17, -0.03, s.a.z);
    const lateralDistance = Math.abs((u - 0.5) * s.width);
    const innerMedialFoldWindow = anteriorFace
      * smooth(3.12, 3.20, s.height)
      * (1 - smooth(3.40, 3.50, s.height))
      * gaussian(s.height, 3.31, 0.13);
    const innerMedialFoldCenter = lerp(0.0065, 0.0085, smooth(3.20, 3.38, s.height));
    const foldEnvelope = edgeEnvelope;
    const innerMedialFoldFold = gaussian(lateralDistance, innerMedialFoldCenter, 0.0048);
    const innerMedialFoldOffset = foldEnvelope * (0.0014 * SCENE_UNITS_PER_METER)
      * innerMedialFoldWindow * innerMedialFoldFold;
    // Keep these bridge attributes present for the common CSV schema. Their
    // non-zero values are now recorded on the paired leg geometries.
    const outerMedialFoldOffset = 0;
    const medialGrooveOffset = 0;
    const anteriorFoldOffset = innerMedialFoldOffset;
    const ischialWindow = gaussian(s.height, 3.62, 0.13);
    const ischialBumps = gaussian(u, 0.14, 0.09) + gaussian(u, 0.86, 0.09);
    const ischialFeature = edgeEnvelope * (0.003 * SCENE_UNITS_PER_METER) * ischialWindow * ischialBumps;

    // Fade every added contour out where the strip narrows to a point;
    // full-height offsets on a near-zero width fold the end rows over.
    const taper = smooth(0, 0.14, s.width);
    const localizedFeatureOffset = taper * ischialFeature;
    const taperedCenterGrooveOffset = taper * centerGrooveOffset;
    const taperedAnteriorFoldOffset = taper * anteriorFoldOffset;
    const addedContourDisplacement = taper * (edgeEnvelope * surfaceContour
      + centralBlendOffset + centerGrooveOffset + anteriorFoldOffset) + localizedFeatureOffset;
    const column = Math.round(u * BRIDGE_TRANSVERSE_SEGMENTS);
    const offsetIndex = row * bridgeColumns + column;
    const anteriorGroinOffset = taper * edgeEnvelope * widthSupport
      * s.inside * anteriorGroinContour;
    const anteriorPelvicPadOffset = taper * edgeEnvelope * widthSupport
      * s.inside * anteriorPelvicMound;
    anteriorGroinOffsets[offsetIndex] = anteriorGroinOffset;
    anteriorPelvicPadOffsets[offsetIndex] = anteriorPelvicPadOffset;
    maximumAnteriorGroinDisplacement = Math.max(
      maximumAnteriorGroinDisplacement, Math.abs(anteriorGroinOffset));
    maximumAnteriorPelvicPadDisplacement = Math.max(
      maximumAnteriorPelvicPadDisplacement, Math.abs(anteriorPelvicPadOffset));
    contourOffsets[offsetIndex] = addedContourDisplacement;
    centralBlendOffsets[offsetIndex] = taper * centralBlendOffset;
    localizedFeatureOffsets[offsetIndex] = localizedFeatureOffset;
    centerGrooveOffsets[offsetIndex] = taperedCenterGrooveOffset;
    maximumAddedContourDisplacement = Math.max(
      maximumAddedContourDisplacement, Math.abs(addedContourDisplacement));
    maximumCentralBlendDisplacement = Math.max(
      maximumCentralBlendDisplacement, Math.abs(taper * centralBlendOffset));
    maximumLocalizedFeatureDisplacement = Math.max(
      maximumLocalizedFeatureDisplacement, Math.abs(localizedFeatureOffset));
    maximumCenterGrooveDisplacement = Math.max(
      maximumCenterGrooveDisplacement, Math.abs(taperedCenterGrooveOffset));
    anteriorFoldOffsets[offsetIndex] = taperedAnteriorFoldOffset;
    outerMedialFoldOffsets[offsetIndex] = outerMedialFoldOffset * taper;
    innerMedialFoldOffsets[offsetIndex] = innerMedialFoldOffset * taper;
    medialGrooveOffsets[offsetIndex] = medialGrooveOffset * taper;
    maximumAnteriorFoldDisplacement = Math.max(
      maximumAnteriorFoldDisplacement, Math.abs(taperedAnteriorFoldOffset));
    maximumOuterMedialFoldDisplacement = Math.max(
      maximumOuterMedialFoldDisplacement, outerMedialFoldOffset * taper);
    maximumInnerMedialFoldDisplacement = Math.max(
      maximumInnerMedialFoldDisplacement, innerMedialFoldOffset * taper);
    maximumMedialGrooveDepth = Math.max(
      maximumMedialGrooveDepth, Math.abs(medialGrooveOffset * taper));

    // Scan-derived anterior frontCenterTransition carry. The averaged reference keeps a
    // nearly flat anterior surface across the fork, while the plain
    // chord-plus-bulge strip hangs 1-2.8 cm behind it between the attachment
    // edges. Carry the anterior rows forward by the measured profile instead
    // of scaling the bulge: the offset vanishes at both attachment edges (the
    // seam vertices must stay on the legs) and fades through the fork pole
    // into the posterior section, so the front-center surface response instead of spiking.
    // The wide arc*arc fade and the width limit matter: a short fade next to
    // the seam built a wall that showed as a jagged flap while walking. The
    // carry therefore reaches only about half of the profile value.
    const frontCenterCarryOffset = smoothedSectionCarryCm[row] * REFERENCE_CM
      * arc * arc * clamp(s.width / 0.20, 0, 1);
    frontCenterCarryOffsets[offsetIndex] = frontCenterCarryOffset;
    maximumFrontCenterTransitionCarryDisplacement = Math.max(
      maximumFrontCenterTransitionCarryDisplacement, Math.abs(frontCenterCarryOffset));

    // Lower-body rear-surface detail on the rear band: rear pelvic center mound,
    // flanking paired rear recesses, outer rear recesses and a faint posterior
    // centerline seam over the posterior-transition dip, displacing along the
    // section's own outward direction (which matches the rendered mesh
    // normal) exactly like the bow so the strip stays smooth. Signed
    // lateral keeps every term bilaterally symmetric, and the edge
    // envelope plus taper keep the seams and the collapsing apex rows
    // untouched.
    const signedLateralCm = (u - 0.5) * s.width / REFERENCE_CM;
    const pairedLateral = (lateral, width) =>
      gaussian(signedLateralCm, lateral, width) + gaussian(signedLateralCm, -lateral, width);
    const perinealPlateauRelief = edgeEnvelope * taper * REFERENCE_CM
      * sectionPerinealPlateauCm[row]
      * gaussian(signedLateralCm, 0, REAR_PELVIC_DETAIL_CM.perinealPlateau.lateralWidth);
    perinealPlateauOffsets[offsetIndex] = perinealPlateauRelief;
    maximumPerinealPlateauDisplacement = Math.max(
      maximumPerinealPlateauDisplacement, Math.abs(perinealPlateauRelief));
    const rearPelvicRelief = edgeEnvelope * taper * REFERENCE_CM * (
      sectionDomeCm[row] * gaussian(signedLateralCm, 0, REAR_PELVIC_DETAIL_CM.dome.lateralWidth)
      + sectionRearPelvicHollowCm[row]
        * pairedLateral(REAR_PELVIC_DETAIL_CM.pairedRearRecesses.lateral, REAR_PELVIC_DETAIL_CM.pairedRearRecesses.lateralWidth)
      + sectionOuterRearRecessCm[row]
        * pairedLateral(REAR_PELVIC_DETAIL_CM.outerRearRecesses.lateral, REAR_PELVIC_DETAIL_CM.outerRearRecesses.lateralWidth)
      + sectionPosteriorDipCm[row] * gaussian(signedLateralCm, 0, REAR_PELVIC_DETAIL_CM.posteriorDip.lateralWidth)
      + sectionPerinealPlateauCm[row]
        * gaussian(signedLateralCm, 0, REAR_PELVIC_DETAIL_CM.perinealPlateau.lateralWidth)
      + sectionCenterlineSeamCm[row] * gaussian(signedLateralCm, 0, REAR_PELVIC_DETAIL_CM.centerlineSeam.lateralWidth)
    );
    rearPelvicOffsets[offsetIndex] = rearPelvicRelief;
    maximumRearPelvicReliefDisplacement = Math.max(
      maximumRearPelvicReliefDisplacement, Math.abs(rearPelvicRelief));

    const bulge = arc * (s.bow - s.relief * arc * gaussian((u - 0.5) * s.width, 0, 0.029))
      + addedContourDisplacement;
    target.copy(s.a).lerp(s.b, u);
    target.y += s.ny * bulge;
    target.z += s.nz * bulge;
    target.z += frontCenterCarryOffset;
    target.y += sectionOutward[row][0] * rearPelvicRelief;
    target.z += sectionOutward[row][1] * rearPelvicRelief;
  });
  geometry.setAttribute('surfaceOffset', new Three.BufferAttribute(contourOffsets, 1));
  geometry.setAttribute('centralBlendOffset', new Three.BufferAttribute(centralBlendOffsets, 1));
  geometry.setAttribute('localizedFeatureOffset', new Three.BufferAttribute(localizedFeatureOffsets, 1));
  geometry.setAttribute('centerGrooveOffset', new Three.BufferAttribute(centerGrooveOffsets, 1));
  geometry.setAttribute('anteriorFoldOffset', new Three.BufferAttribute(anteriorFoldOffsets, 1));
  geometry.setAttribute('outerMedialFoldOffset', new Three.BufferAttribute(outerMedialFoldOffsets, 1));
  geometry.setAttribute('innerMedialFoldOffset', new Three.BufferAttribute(innerMedialFoldOffsets, 1));
  geometry.setAttribute('medialGrooveOffset',
    new Three.BufferAttribute(medialGrooveOffsets, 1));
  geometry.setAttribute('frontCenterCarryOffset',
    new Three.BufferAttribute(frontCenterCarryOffsets, 1));
  geometry.setAttribute('anteriorGroinOffset',
    new Three.BufferAttribute(anteriorGroinOffsets, 1));
  geometry.setAttribute('anteriorPelvicPadOffset',
    new Three.BufferAttribute(anteriorPelvicPadOffsets, 1));
  geometry.setAttribute('rearPelvicOffset',
    new Three.BufferAttribute(rearPelvicOffsets, 1));
  geometry.setAttribute('perinealPlateauOffset',
    new Three.BufferAttribute(perinealPlateauOffsets, 1));
  const columns = BRIDGE_TRANSVERSE_SEGMENTS + 1;
  const rowCount = geometry.getAttribute('position').count / columns;
  const positionArray = geometry.getAttribute('position').array;
  const collapsedRows = [];
  const collapsedRowTolerance = 1e-7;
  for (let row = 0; row < rowCount; row++) {
    const first = row * columns * 3;
    let maximumRadius = 0;
    for (let column = 1; column < columns; column++) {
      const offset = (row * columns + column) * 3;
      maximumRadius = Math.max(maximumRadius, Math.hypot(
        positionArray[offset] - positionArray[first],
        positionArray[offset + 1] - positionArray[first + 1],
        positionArray[offset + 2] - positionArray[first + 2]
      ));
    }
    if (maximumRadius <= collapsedRowTolerance) collapsedRows.push(row);
  }

  // A collapsed transverse section is a single pole, not 33 coincident
  // vertices. Weld its indices before removing zero-area faces so the
  // surviving triangles form a connected fan with shared edges.
  const collapsedRowSet = new Set(collapsedRows);
  const index = geometry.index.array;
  for (let i = 0; i < index.length; i++) {
    const row = Math.floor(index[i] / columns);
    if (collapsedRowSet.has(row)) index[i] = row * columns;
  }
  // Keep the bridge's source winding convention before the axis-reflection
  // conversion below (sourceToStudio performs the matching second flip).
  for (let i = 0; i < index.length; i += 3) {
    [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  }

  const validIndices = [];
  let removedDegenerateTriangles = 0;
  let removedOutsideCollapsedRows = 0;
  const minimumTriangleArea = 1e-10; // m²; below visible/meaningful surface scale.
  for (let i = 0; i < index.length; i += 3) {
    const ia = index[i];
    const ib = index[i + 1];
    const ic = index[i + 2];
    const ax = positionArray[ia * 3];
    const ay = positionArray[ia * 3 + 1];
    const az = positionArray[ia * 3 + 2];
    const abx = positionArray[ib * 3] - ax;
    const aby = positionArray[ib * 3 + 1] - ay;
    const abz = positionArray[ib * 3 + 2] - az;
    const acx = positionArray[ic * 3] - ax;
    const acy = positionArray[ic * 3 + 1] - ay;
    const acz = positionArray[ic * 3 + 2] - az;
    const crossX = aby * acz - abz * acy;
    const crossY = abz * acx - abx * acz;
    const crossZ = abx * acy - aby * acx;
    const area = 0.5 * Math.hypot(crossX, crossY, crossZ);
    if (ia === ib || ib === ic || ic === ia || area <= minimumTriangleArea) {
      removedDegenerateTriangles++;
      const rows = [ia, ib, ic].map(value => Math.floor(value / columns));
      if (!rows.some(row => collapsedRowSet.has(row))) removedOutsideCollapsedRows++;
      continue;
    }
    validIndices.push(ia, ib, ic);
  }
  geometry.setIndex(validIndices);
  geometry.computeVertexNormals(); // open strip: no periodic stitching
  geometry.name = 'Parametric inner-thigh bridge';
  sourceToStudio(geometry);
  const seamContinuity = matchBridgeSeamCurvature(
    geometry, legGeometries, BRIDGE_TRANSVERSE_SEGMENTS, collapsedRowSet);
  const postCorrectionWeld = weldNearDuplicateBridgeRowVertices(
    geometry, BRIDGE_TRANSVERSE_SEGMENTS, 1e-9, minimumTriangleArea);
  geometry.computeVertexNormals();
  stitchBridgeBoundaryNormals(geometry, legGeometries, BRIDGE_TRANSVERSE_SEGMENTS);

  // A welded pole has one shared geometric normal. At the exact convergence
  // point, blend both leg-side boundary normals rather than selecting a side.
  const bridgeNormal = geometry.getAttribute('normal');
  for (const row of collapsedRows) {
    const left = row * columns;
    const right = row * columns + BRIDGE_TRANSVERSE_SEGMENTS;
    let nx = bridgeNormal.getX(left) + bridgeNormal.getX(right);
    let ny = bridgeNormal.getY(left) + bridgeNormal.getY(right);
    let nz = bridgeNormal.getZ(left) + bridgeNormal.getZ(right);
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    for (let column = 0; column < columns; column++) {
      bridgeNormal.setXYZ(row * columns + column, nx, ny, nz);
    }
  }
  // Welded-away vertices are unused; give them their representative's normal.
  postCorrectionWeld.remap.forEach((target, vertex) => {
    if (target !== vertex) {
      bridgeNormal.setXYZ(vertex, bridgeNormal.getX(target),
        bridgeNormal.getY(target), bridgeNormal.getZ(target));
    }
  });
  bridgeNormal.needsUpdate = true;
  // The seam correction changes bridge positions; refresh bounds before rendering.
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.surfaceRefinement = {
    transverseSegments: BRIDGE_TRANSVERSE_SEGMENTS,
    longitudinalSections: sections.length,
    sectionHeightsMeters: sections.map(section => section.height),
    profile: 'anatomical-inner-thigh-bridge-v2',
    contour: 'paired adductor masses, gracilis ridges, midline separation groove, ischial landmarks',
    centralRegion: 'lofted anterior groin with paired proximal-thigh volumes and central separation; broad posterior perineal transition with flanking recesses',
    anteriorGroinContour: 'paired anterior masses and shallow midline separation integrated into the bridge surface',
    maximumAnteriorGroinDisplacementMeters: maximumAnteriorGroinDisplacement / SCENE_UNITS_PER_METER,
    anteriorPelvicPad: 'broad central anterior volume lofted into the front bridge surface',
    maximumAnteriorPelvicPadDisplacementMeters: maximumAnteriorPelvicPadDisplacement / SCENE_UNITS_PER_METER,
    anteriorFoldContour: 'narrow medial inner fold ridge blended into the bridge; outer ridge and adjacent recess carried by paired front-medial leg surfaces',
    outerMedialFoldSurface: 'paired front-medial leg skins',
    medialGrooveSurface: 'paired front-medial leg skins',
    frontCenterCarry: 'scan-derived anterior carry of the front wedge rows and front under-arc toward the reference plateau',
    frontCenterCarryProfileCm: FRONT_CENTER_CARRY_PROFILE_CM,
    maximumFrontCenterTransitionCarryMeters: maximumFrontCenterTransitionCarryDisplacement / SCENE_UNITS_PER_METER,
    frontCenterCarryEdgeFadeSceneUnits: [0.0004, 0.008],
    sectionFrontArc,
    sectionAnteriorWeight: sections.map(section => section.inside),
    rearPelvicDetail: 'rear pelvic center mound, flanking recesses, outer rear recesses, posterior-transition dip and broad perineal plateau, arc-anchored to the fork pole (reference-derived: the reference per-part profiles measure the anterior surface only)',
    perinealPlateau: 'broad low-amplitude posterior volume between the fork and posterior transition',
    maximumPerinealPlateauDisplacementMeters: maximumPerinealPlateauDisplacement / SCENE_UNITS_PER_METER,
    rearPelvicDetailProfileCm: REAR_PELVIC_DETAIL_CM,
    maximumRearPelvicReliefMeters: maximumRearPelvicReliefDisplacement / SCENE_UNITS_PER_METER,
    sectionRearArcCm,
    centralBlendAmplitudeMeters: 0.002,
    localizedFeatureAmplitudeMeters: 0.003,
    centerGrooveAmplitudeMeters: 0.00055,
    outerMedialFoldAmplitudeMeters: 0.0028,
    innerMedialFoldAmplitudeMeters: 0.0014,
    medialGrooveDepthMeters: 0.00085,
    maximumOuterMedialFoldDisplacementMeters: maximumOuterMedialFoldDisplacement / SCENE_UNITS_PER_METER,
    maximumInnerMedialFoldDisplacementMeters: maximumInnerMedialFoldDisplacement / SCENE_UNITS_PER_METER,
    maximumMedialGrooveDepthMeters: maximumMedialGrooveDepth / SCENE_UNITS_PER_METER,
    maximumAnteriorFoldDisplacementMeters: maximumAnteriorFoldDisplacement / SCENE_UNITS_PER_METER,
    maximumDisplacementMeters: maximumAddedContourDisplacement / SCENE_UNITS_PER_METER,
    maximumCentralBlendDisplacementMeters: maximumCentralBlendDisplacement / SCENE_UNITS_PER_METER,
    maximumLocalizedFeatureDisplacementMeters: maximumLocalizedFeatureDisplacement / SCENE_UNITS_PER_METER,
    maximumCenterGrooveDisplacementMeters: maximumCenterGrooveDisplacement / SCENE_UNITS_PER_METER,
    removedDegenerateTriangles:
      removedDegenerateTriangles + postCorrectionWeld.removedDegenerateTriangles,
    postCorrectionWeldedVertices: postCorrectionWeld.weldedVertices,
    postCorrectionRemovedDegenerateTriangles: postCorrectionWeld.removedDegenerateTriangles,
    removedOutsideCollapsedRows,
    collapsedRows,
    collapsedRowToleranceMeters: collapsedRowTolerance,
    minimumTriangleAreaMetersSquared: minimumTriangleArea,
    seamContinuity,
    boundaryPositions: 'provided body attachment curves retained'
  };
  return geometry;
}

/** Fan that closes the top ring of the torso. Call with the studio-space torso. */
function createWaistCapGeometry(Three, torso, config) {
  const segments = 168;
  const ring = 100 * (segments + 1);
  const p = torso.getAttribute('position');
  const height = p.getZ(ring) + BODY_REFERENCE_FRAME.sourceHeightOffset;
  const positions = [0, config.dressCenterZ, height - BODY_REFERENCE_FRAME.sourceHeightOffset];
  const uvs = [0.5, 0.5];
  const indices = [];
  for (let i = 0; i < segments; i++) {
    positions.push(p.getX(ring + i), p.getY(ring + i), p.getZ(ring + i));
    uvs.push(0.5 + 0.45 * p.getX(ring + i), 0.5 + 0.45 * (p.getY(ring + i) - config.dressCenterZ));
    indices.push(0, (i + 1) % segments + 1, i + 1); // winding mirrored with the axes
  }
  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Three.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'Parametric waist cap';
  return geometry;
}

function createRig(Three, bodyGroup) {
  const pelvis = new Three.Group();
  pelvis.name = 'Body waist / skirt anchor';
  pelvis.position.set(0, 0, 0);
  bodyGroup.add(pelvis);

  const rigRoot = new Three.Group();
  rigRoot.name = 'Body attachment anchors';
  bodyGroup.add(rigRoot);
  const jointRegistry = new Map();
  for (const side of [-1, 1]) {
    const label = side < 0 ? 'Left' : 'Right';
    const hip = new Three.Group();
    hip.name = label + ' hip';
    hip.position.set(side * 0.407, 0.02, -0.82);
    rigRoot.add(hip);
    const knee = new Three.Group();
    knee.name = label + ' knee';
    knee.position.set(side * 0.02, 0, -1.25);
    hip.add(knee);
    const ankle = new Three.Group();
    ankle.name = label + ' ankle';
    ankle.position.set(0, 0, -1.13);
    knee.add(ankle);
    jointRegistry.set(label + ' hip', {name: label + ' hip', pivot: hip});
    jointRegistry.set(label + ' knee', {name: label + ' knee', pivot: knee});
    jointRegistry.set(label + ' ankle', {name: label + ' ankle', pivot: ankle});
  }
  return {pelvis, rigRoot, rig: {jointRegistry}, jointRegistry};
}

export function createParametricBody({
  THREE: Three = THREE,
  bodyGroup,
  material,
  bodyData,
  bodyParameters
}) {
  if (!bodyGroup) throw new Error('createParametricBody requires bodyGroup.');
  if (!material) throw new Error('createParametricBody requires the existing skin material.');
  const config = bodyData?.data?.config ?? bodyData?.config;
  if (bodyData?.schema !== 'body-surface-data-v1' || !config?.profile || !config?.torsoSections || !config?.footSections) {
    throw new Error('The Body surface data is missing the required geometry tables.');
  }

  const parameters = normalizeBodyParameters(bodyParameters);
  const evaluator = createEvaluator(config);
  const meshes = [];
  const legMeshes = [];
  const footMeshes = [];

  for (const side of [-1, 1]) {
    const sourceLegGeometry = createLegGeometry(Three, evaluator, side);
    applyProvidedFootSurface(Three, evaluator, side, sourceLegGeometry, bodyData);
    const footGeometry = createFootAssetGeometry(Three, evaluator, side, sourceLegGeometry, bodyData);
    const skinGeometry = sourceToStudio(sourceLegGeometry);
    applyBodyParameterMorph(skinGeometry, parameters, 'legs', {
      side,
      mirrorRow: evaluator.mirrorRow
    });
    const skin = new Three.Mesh(skinGeometry, material);
    skin.name = side < 0 ? 'Body left parametric skin' : 'Body right parametric skin';
    skin.castShadow = true;
    skin.receiveShadow = true;
    skin.frustumCulled = false;
    skin.userData.bodySurface = skinGeometry.userData.bodySurface;
    bodyGroup.add(skin);
    meshes.push(skin);
    legMeshes.push(skin);

    sourceToStudio(footGeometry);
    const foot = new Three.Mesh(footGeometry, material);
    foot.name = side < 0 ? 'Body left parametric foot' : 'Body right parametric foot';
    foot.castShadow = true;
    foot.receiveShadow = true;
    foot.frustumCulled = false;
    foot.userData.bodySurface = footGeometry.userData.bodySurface;
    bodyGroup.add(foot);
    meshes.push(foot);
    footMeshes.push(foot);
  }

  const torsoGeometry = createTorsoGeometry(Three, evaluator);
  applyBodyParameterMorph(torsoGeometry, parameters, 'lower-torso');
  const bodyMesh = new Three.Mesh(torsoGeometry, material);
  bodyMesh.name = 'Parametric upper torso';
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyMesh.frustumCulled = false;
  bodyMesh.userData.procedural = {
    method: 'table-driven cubic-Hermite parametric surface',
    generatedAtRuntime: true,
    angularSegments: 168,
    verticalRows: 100,
    vertexCount: torsoGeometry.getAttribute('position').count,
    triangleCount: torsoGeometry.index.count / 3
  };
  bodyGroup.add(bodyMesh);
  meshes.push(bodyMesh);

  const waistGeometry = createPelvisGeometry(Three, evaluator);
  applyBodyParameterMorph(waistGeometry, parameters, 'pelvis');
  const waistMesh = new Three.Mesh(waistGeometry, material);
  waistMesh.name = 'Parametric waist seam patch';
  waistMesh.castShadow = true;
  waistMesh.receiveShadow = true;
  waistMesh.frustumCulled = false;
  bodyGroup.add(waistMesh);
  meshes.push(waistMesh);

  const addSkin = geometry => {
    const mesh = new Three.Mesh(geometry, material);
    mesh.name = geometry.name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    bodyGroup.add(mesh);
    meshes.push(mesh);
    return mesh;
  };
  const bridgeMesh = addSkin(roundBridge(
    createInnerBridgeGeometry(Three, evaluator, legMeshes.map(mesh => mesh.geometry)), BRIDGE_TRANSVERSE_SEGMENTS + 1));
  addSkin(createWaistCapGeometry(Three, torsoGeometry, config));


  const anchors = createRig(Three, bodyGroup);
  bodyGroup.updateMatrixWorld(true);
  let disposed = false;
  return {
    bodyMesh,
    geometry: torsoGeometry,
    waistMesh,
    waistGeometry,
    meshes,
    legMeshes,
    footMeshes,
    bridgeMesh,
    pelvis: anchors.pelvis,
    rig: anchors.rig,
    jointRegistry: anchors.jointRegistry,
    evaluator,
    bodyParameters: parameters,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      anchors.pelvis.removeFromParent();
      anchors.rigRoot.removeFromParent();
    }
  };
}
