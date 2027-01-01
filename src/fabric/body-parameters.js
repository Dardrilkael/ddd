export const BODY_PARAMETERS_SCHEMA = 'body-parameters-v1';
export const BODY_PARAMETER_STORAGE_KEY = 'cloth-form.body-parameters.v1';

// Shared studio reference frame. Keep the lower and upper generators in sync.
export const BODY_REFERENCE_FRAME = Object.freeze({
  floorZ: -4.54,
  stature: 7.68,
  sourceHeightOffset: 4
});

const MIN_SCALE = 0.75;
const MAX_SCALE = 1.25;

const REGION_PARAMETER_KEYS = Object.freeze({
  legs: ['hipWidth', 'thighWidth', 'calfWidth', 'legDepth'],
  'lower-torso': ['torsoWidth', 'torsoDepth', 'abdomenWidth', 'abdomenDepth', 'waistWidth'],
  pelvis: ['pelvisWidth', 'pelvisDepth']
});

export const BODY_PARAMETER_FIELDS = Object.freeze([
  {key: 'height', label: 'Overall height', group: 'Size', min: 75, max: 125, step: 1},
  {key: 'torsoWidth', label: 'Torso width', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'torsoDepth', label: 'Torso depth', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'abdomenWidth', label: 'Abdomen width', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'abdomenDepth', label: 'Abdomen depth', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'waistWidth', label: 'Waist width', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'chestWidth', label: 'Chest width', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'chestDepth', label: 'Chest depth', group: 'Torso', min: 75, max: 125, step: 1},
  {key: 'pelvisWidth', label: 'Pelvis width', group: 'Pelvis', min: 75, max: 125, step: 1},
  {key: 'pelvisDepth', label: 'Pelvis depth', group: 'Pelvis', min: 75, max: 125, step: 1},
  {key: 'hipWidth', label: 'Upper thigh / hip width', group: 'Legs', min: 75, max: 125, step: 1},
  {key: 'thighWidth', label: 'Thigh width', group: 'Legs', min: 75, max: 125, step: 1},
  {key: 'calfWidth', label: 'Calf width', group: 'Legs', min: 75, max: 125, step: 1},
  {key: 'legDepth', label: 'Leg depth', group: 'Legs', min: 75, max: 125, step: 1},
  {key: 'shoulderWidth', label: 'Shoulder width', group: 'Shoulders & arms', min: 75, max: 125, step: 1},
  {key: 'armWidth', label: 'Arm width', group: 'Shoulders & arms', min: 75, max: 125, step: 1},
  {key: 'armDepth', label: 'Arm depth', group: 'Shoulders & arms', min: 75, max: 125, step: 1},
  {key: 'neckWidth', label: 'Neck width', group: 'Head & neck', min: 75, max: 125, step: 1},
  {key: 'neckDepth', label: 'Neck depth', group: 'Head & neck', min: 75, max: 125, step: 1},
  {key: 'headWidth', label: 'Head width', group: 'Head & neck', min: 75, max: 125, step: 1},
  {key: 'headDepth', label: 'Head depth', group: 'Head & neck', min: 75, max: 125, step: 1},
  {key: 'headHeight', label: 'Head height', group: 'Head & neck', min: 75, max: 125, step: 1}
].map(field => Object.freeze(field)));

export const DEFAULT_BODY_PARAMETERS = Object.freeze(Object.fromEntries(
  BODY_PARAMETER_FIELDS.map(({key}) => [key, 1])
));

function smoothstep(a, b, value) {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function finiteScale(value, key) {
  if (!Number.isFinite(value)) {
    throw new TypeError('Body parameter "' + key + '" must be a finite number.');
  }
  if (value < MIN_SCALE || value > MAX_SCALE) {
    throw new RangeError('Body parameter "' + key + '" must be between '
      + MIN_SCALE + ' and ' + MAX_SCALE + '.');
  }
  return value;
}

/** Validate and freeze a complete parameter snapshot; omitted values use the reference shape. */
export function normalizeBodyParameters(input = {}) {
  if (input?.schema !== undefined && input.schema !== BODY_PARAMETERS_SCHEMA) {
    throw new Error('Unsupported body parameter schema: ' + input.schema);
  }
  if (input && typeof input === 'object' && Object.hasOwn(input, 'values')) {
    for (const key of Object.keys(input)) {
      if (key !== 'schema' && key !== 'values') {
        throw new RangeError('Unknown body parameter field: "' + key + '".');
      }
    }
  }
  const source = input?.schema === BODY_PARAMETERS_SCHEMA ? input.values : input?.values ?? input;
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('Body parameters must be an object.');
  }
  // Reject misspelled and unknown fields instead of silently saving a shape
  // that the generators will partially or completely ignore.
  const supportedKeys = new Set(BODY_PARAMETER_FIELDS.map(field => field.key));
  for (const key of Object.keys(source)) {
    if (!supportedKeys.has(key)) {
      throw new RangeError('Unknown body parameter: "' + key + '".');
    }
  }
  const normalized = {};
  for (const {key} of BODY_PARAMETER_FIELDS) {
    const value = Object.hasOwn(source, key) ? source[key] : DEFAULT_BODY_PARAMETERS[key];
    normalized[key] = finiteScale(value, key);
  }
  return Object.freeze(normalized);
}

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Read a saved shape. Corrupt or unsupported data safely falls back to the reference shape. */
export function readBodyParameters(storage) {
  try {
    const target = resolveStorage(storage);
    if (!target) return DEFAULT_BODY_PARAMETERS;
    const raw = target.getItem(BODY_PARAMETER_STORAGE_KEY);
    if (!raw) return DEFAULT_BODY_PARAMETERS;
    const parsed = JSON.parse(raw);
    if (parsed?.schema !== BODY_PARAMETERS_SCHEMA) return DEFAULT_BODY_PARAMETERS;
    return normalizeBodyParameters(parsed);
  } catch {
    return DEFAULT_BODY_PARAMETERS;
  }
}

/** Persist one validated snapshot. Returns false when storage is unavailable. */
export function writeBodyParameters(input, storage) {
  const parameters = normalizeBodyParameters(input);
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    target.setItem(BODY_PARAMETER_STORAGE_KEY, JSON.stringify({
      schema: BODY_PARAMETERS_SCHEMA,
      values: parameters
    }));
    return true;
  } catch {
    return false;
  }
}

export function resetBodyParameters(storage) {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    target.removeItem(BODY_PARAMETER_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

function ringGrid(geometry, region) {
  const surface = geometry?.userData?.bodySurface ?? {};
  const parametric = geometry?.userData?.parametric ?? {};
  const angularSegments = surface.angularSegments ?? parametric.angularSegments;
  const verticalSegments = surface.verticalRows ?? surface.verticalSegments ?? parametric.verticalSegments;
  if (!Number.isInteger(angularSegments) || !Number.isInteger(verticalSegments)) return null;
  const columns = angularSegments + 1;
  const rows = verticalSegments + 1;
  if (geometry.getAttribute('position')?.count !== columns * rows) return null;
  return {columns, rows, region};
}

function parameterScales(region, row, rows, centerZ, parameters) {
  const t = rows > 1 ? row / (rows - 1) : 0;
  if (region === 'legs') {
    // sourceToStudio maps source Y to studio Z with a -4 unit offset.
    const sourceHeight = centerZ + BODY_REFERENCE_FRAME.sourceHeightOffset;
    const hip = smoothstep(2.72, 3.02, sourceHeight) * (1 - smoothstep(3.52, 3.88, sourceHeight));
    const thigh = smoothstep(1.88, 2.18, sourceHeight) * (1 - smoothstep(2.82, 3.12, sourceHeight));
    // Keep the foot/ankle attachment unchanged; calf shaping fades in above it.
    const calf = smoothstep(1.16, 1.42, sourceHeight) * (1 - smoothstep(1.72, 1.98, sourceHeight));
    const width = 1
      + (parameters.hipWidth - 1) * hip
      + (parameters.thighWidth - 1) * thigh
      + (parameters.calfWidth - 1) * calf;
    const depthWeight = Math.max(hip, thigh, calf);
    const depth = 1 + (parameters.legDepth - 1) * depthWeight;
    return {width, depth};
  }
  if (region === 'lower-torso') {
    // The lower torso's final ring is the upper-body waist seam. Calculate its
    // waist influence from the same normalized height used by trunkPoint().
    const normalizedHeight = (centerZ - BODY_REFERENCE_FRAME.floorZ) / BODY_REFERENCE_FRAME.stature;
    const waist = smoothstep(0.60, 0.66, normalizedHeight)
      * (1 - smoothstep(0.70, 0.75, normalizedHeight));
    const abdomen = smoothstep(0.50, 0.56, normalizedHeight)
      * (1 - smoothstep(0.61, 0.66, normalizedHeight));
    return {
      width: parameters.torsoWidth
        * (1 + (parameters.abdomenWidth - 1) * abdomen)
        * (1 + (parameters.waistWidth - 1) * waist),
      depth: parameters.torsoDepth * (1 + (parameters.abdomenDepth - 1) * abdomen)
    };
  }
  if (region === 'pelvis') {
    return {width: parameters.pelvisWidth, depth: parameters.pelvisDepth};
  }
  return {width: 1, depth: 1};
}

/**
 * Apply a smooth cross-section morph to a regular periodic grid.
 * Ring centroids are preserved, which keeps each region's centerline and attachment frame fixed.
 */
function stitchMorphNormals(geometry, angularSegments, verticalSegments, side = 0, mirrorRow = null) {
  const normal = geometry.getAttribute('normal');
  if (!normal) return;
  for (let row = 0; row <= verticalSegments; row++) {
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
    for (let row = mirrorRow; row <= verticalSegments; row++) {
      for (const column of seamColumns) {
        const index = row * (angularSegments + 1) + column;
        const ny = normal.getY(index), nz = normal.getZ(index);
        const length = Math.hypot(ny, nz) || 1;
        normal.setXYZ(index, 0, ny / length, nz / length);
      }
    }
  }
  normal.needsUpdate = true;
}

/** Apply one bounded regional cross-section morph before garment construction. */
export function applyBodyParameterMorph(geometry, input, region, {side = 0, mirrorRow = null} = {}) {
  const parameters = normalizeBodyParameters(input);
  const regionKeys = REGION_PARAMETER_KEYS[region];
  if (!regionKeys) throw new RangeError('Unknown body parameter region: ' + region + '.');
  // The common reference shape is a true fast path: no per-vertex scan or
  // normal recomputation is needed when all parameters for this region are 1.
  if (regionKeys.every(key => parameters[key] === 1)) {
    return {applied: false, changedVertices: 0, maximumDisplacement: 0};
  }
  const grid = ringGrid(geometry, region);
  if (!grid) return {applied: false, changedVertices: 0, maximumDisplacement: 0};
  const {columns, rows} = grid;
  const position = geometry.getAttribute('position');
  let changedVertices = 0;
  let maximumDisplacement = 0;

  for (let row = 0; row < rows; row++) {
    const first = row * columns;
    const uniqueColumns = columns - 1;
    let centerX = 0, centerY = 0, centerZ = 0;
    for (let column = 0; column < uniqueColumns; column++) {
      const index = first + column;
      centerX += position.getX(index);
      centerY += position.getY(index);
      centerZ += position.getZ(index);
    }
    centerX /= uniqueColumns;
    centerY /= uniqueColumns;
    centerZ /= uniqueColumns;
    const {width, depth} = parameterScales(region, row, rows, centerZ, parameters);
    if (Math.abs(width - 1) < 1e-9 && Math.abs(depth - 1) < 1e-9) continue;

    for (let column = 0; column < uniqueColumns; column++) {
      const index = first + column;
      const x = position.getX(index), y = position.getY(index);
      const nextX = centerX + (x - centerX) * width;
      const nextY = centerY + (y - centerY) * depth;
      const displacement = Math.hypot(nextX - x, nextY - y);
      if (displacement <= 1e-10) continue;
      position.setXY(index, nextX, nextY);
      maximumDisplacement = Math.max(maximumDisplacement, displacement);
      changedVertices++;
    }
    // The duplicated periodic vertex must stay coincident with the first.
    position.setXYZ(first + uniqueColumns,
      position.getX(first), position.getY(first), position.getZ(first));
  }

  if (changedVertices) {
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    stitchMorphNormals(geometry, columns - 1, rows - 1, side, mirrorRow);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  return {applied: changedVertices > 0, changedVertices, maximumDisplacement};
}

/**
 * Overall height sizes the whole body group about the floor, so skin, joints,
 * clothing and soft tissue stay fitted to each other. The group is Z up in its
 * own frame.
 */
export function applyBodyHeight(group, input) {
  const {height} = normalizeBodyParameters(input);
  if (height === 1) return;
  const shift = group.position.clone().set(0, 0, BODY_REFERENCE_FRAME.floorZ * (1 - height))
    .multiply(group.scale).applyQuaternion(group.quaternion);
  group.position.add(shift);
  group.scale.multiplyScalar(height);
  group.updateMatrixWorld(true);
}

export function bodyParameterSnapshot(parameters = DEFAULT_BODY_PARAMETERS) {
  return {
    schema: BODY_PARAMETERS_SCHEMA,
    values: normalizeBodyParameters(parameters)
  };
}

