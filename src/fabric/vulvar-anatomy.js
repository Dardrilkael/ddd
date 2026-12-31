import {BODY_REFERENCE_FRAME} from './body-parameters.js';

/**
 * Reference-calibrated procedural external anatomy.
 * The FBX is used only for offline measurements; no source vertices, faces,
 * UVs, or morph arrays are loaded or copied into this generator.
 * DDD coordinates: +X right, +Y anterior, +Z up.
 */
export const VULVAR_REFERENCE = Object.freeze({
  statureCm: 180,
  forkHeightCm: 86.6,
  regions: Object.freeze({
    monsPubis: {x: [-1.88, 1.88], height: [88.86, 93.45], depth: [4.69, 8.19], deltaCm: 0.266},
    labiaMajora: {x: [-1.68, 1.68], height: [88.57, 89.49], depth: [-0.15, 5.14], deltaCm: 0.197},
    labiaMinora: {x: [-0.60, 0.65], height: [88.46, 89.09], depth: [-0.20, 4.20], deltaCm: 0.692},
    clitoralHood: {x: [-0.58, 0.58], height: [88.63, 90.28], depth: [3.65, 7.06], deltaCm: 0.703},
    clitoris: {x: [-0.11, 0.11], height: [88.91, 89.04], depth: [4.97, 5.11], deltaCm: 0.079},
    urethralMeatus: {x: [-0.09, 0.12], height: [89.08, 89.45], depth: [2.89, 3.09], deltaCm: 0.149},
    vaginalOpening: {x: [-0.32, 0.31], height: [88.85, 89.47], depth: [0.23, 3.03], deltaCm: 0.442}
  })
});

function makeDoubleSidedQueryMeshes(Three, meshes) {
  const material = new Three.MeshBasicMaterial({side: Three.DoubleSide});
  const proxies = [];
  for (const mesh of meshes ?? []) {
    if (!mesh?.geometry) continue;
    const proxy = new Three.Mesh(mesh.geometry, material);
    proxy.matrixAutoUpdate = false;
    proxy.matrixWorld.copy(mesh.matrixWorld);
    proxy.matrixWorldNeedsUpdate = false;
    proxies.push(proxy);
  }
  return {proxies, dispose: () => material.dispose()};
}

function makeSurfaceProjector(Three, bodyGroup, body) {
  const query = makeDoubleSidedQueryMeshes(Three, body.meshes);
  const raycaster = new Three.Raycaster();
  raycaster.near = 0;
  raycaster.far = 32;
  const originY = 3;
  const worldOrigin = bodyGroup.localToWorld(new Three.Vector3(0, originY, 0));
  const direction = bodyGroup.localToWorld(new Three.Vector3(0, originY - 1, 0))
    .sub(worldOrigin).normalize();
  const cache = new Map();

  function project(x, z) {
    const key = String(Math.round(x * 10000)) + ':' + String(Math.round(z * 10000));
    if (cache.has(key)) return cache.get(key);
    const origin = bodyGroup.localToWorld(new Three.Vector3(x, originY, z));
    raycaster.set(origin, direction);
    const hits = raycaster.intersectObjects(query.proxies, false);
    let result = null;
    for (const hit of hits) {
      if (!hit.face) continue;
      const worldNormal = hit.face.normal.clone()
        .applyMatrix3(new Three.Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize();
      const localPoint = bodyGroup.worldToLocal(hit.point.clone());
      const localNormal = bodyGroup.worldToLocal(hit.point.clone().add(worldNormal))
        .sub(localPoint).normalize();
      if (Math.abs(localNormal.y) < 0.12) continue;
      if (localNormal.y < 0) localNormal.negate();
      result = {point: localPoint, normal: localNormal};
      break;
    }
    cache.set(key, result);
    return result;
  }
  project.dispose = query.dispose;
  return project;
}

function makePatchGeometry(Three, project, scale, spec) {
  const rows = spec.rows ?? 18;
  const columns = spec.columns ?? 16;
  const stride = columns + 1;
  const layerSize = (rows + 1) * stride;
  const positions = new Float32Array(layerSize * 2 * 3);
  const indices = [];
  let hits = 0;
  const side = spec.side ?? 1;
  const baseX = (spec.centerXCm ?? 0) * side;
  const samples = new Array(layerSize);
  const centerZ = spec.forkZ + (spec.centerHeightCm - VULVAR_REFERENCE.forkHeightCm) * scale;
  const anchor = project(baseX * scale, centerZ);

  for (let row = 0; row <= rows; row++) {
    const t = row / rows * 2 - 1;
    for (let column = 0; column <= columns; column++) {
      const q = column / columns * 2 - 1;
      const widthTaper = Math.sqrt(Math.max(0, 1 - t * t));
      const x = (baseX + side * q * spec.halfWidthCm * widthTaper) * scale;
      const heightCm = spec.centerHeightCm + t * spec.halfHeightCm
        + (spec.heightCurveCm ?? 0) * q * q;
      const z = spec.forkZ + (heightCm - VULVAR_REFERENCE.forkHeightCm) * scale;
      const hit = project(x, z);
      if (hit) hits++;
      samples[row * stride + column] = {x, z, hit};
    }
  }

  const validSamples = samples.filter(sample => sample.hit);
  for (const sample of samples) {
    if (sample.hit) continue;
    let nearest = null, nearestDistance = Infinity;
    for (const candidate of validSamples) {
      const dx = candidate.x - sample.x, dz = candidate.z - sample.z;
      const distance = dx * dx + dz * dz;
      if (distance < nearestDistance) { nearestDistance = distance; nearest = candidate; }
    }
    sample.hit = nearest && nearestDistance < 0.04 * 0.04 ? nearest.hit : anchor;
  }
  if (!anchor || hits < layerSize * 0.45) {
    throw new Error('Could not project the ' + spec.name + ' generator onto DDD anterior skin surface.');
  }

  const backInset = (spec.backInsetCm ?? 0.025) * scale;
  const baseLift = (spec.baseLiftCm ?? 0.008) * scale;
  const bulge = (spec.bulgeCm ?? 0) * scale;
  const depression = (spec.depressionCm ?? 0) * scale;
  for (let row = 0; row <= rows; row++) {
    const t = row / rows * 2 - 1;
    for (let column = 0; column <= columns; column++) {
      const q = column / columns * 2 - 1;
      const index = row * stride + column;
      const hit = samples[index].hit;
      const radial = Math.max(0, (1 - t * t) * (1 - q * q));
      const envelope = Math.pow(radial, spec.profilePower ?? 0.72);
      const offset = baseLift + (bulge - depression) * envelope;
      hit.point.clone().addScaledVector(hit.normal, offset).toArray(positions, index * 3);
      hit.point.clone().addScaledVector(hit.normal, -backInset)
        .toArray(positions, (layerSize + index) * 3);
    }
  }

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const a = row * stride + column, b = a + stride, c = b + 1, d = a + 1;
      indices.push(a, b, c, a, c, d);
      indices.push(layerSize + a, layerSize + c, layerSize + b,
        layerSize + a, layerSize + d, layerSize + c);
    }
  }
  const boundary = [];
  for (let c = 0; c <= columns; c++) boundary.push(c);
  for (let r = 1; r <= rows; r++) boundary.push(r * stride + columns);
  for (let c = columns - 1; c >= 0; c--) boundary.push(rows * stride + c);
  for (let r = rows - 1; r > 0; r--) boundary.push(r * stride);
  for (let i = 0; i < boundary.length; i++) {
    const a = boundary[i], b = boundary[(i + 1) % boundary.length];
    indices.push(a, layerSize + a, layerSize + b, a, layerSize + b, b);
  }

  const geometry = new Three.BufferGeometry();
  geometry.setAttribute('position', new Three.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.name = 'Procedural ' + spec.name;
  geometry.userData.procedural = {
    generator: 'reference-calibrated-anatomical-patch-v1',
    source: 'sparse FBX morph-target measurements; no source mesh vertices imported',
    referenceHeightCm: VULVAR_REFERENCE.statureCm,
    measuredRegion: spec.referenceRegion,
    projectedSamples: hits,
    fallbackSamples: layerSize - hits,
    rows,
    columns
  };
  return geometry;
}

function createPart(Three, group, project, scale, spec) {
  const geometry = makePatchGeometry(Three, project, scale, spec);
  const mesh = new Three.Mesh(geometry, spec.material);
  mesh.name = spec.name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = spec.renderOrder ?? 2;
  mesh.userData.procedural = geometry.userData.procedural;
  group.add(mesh);
  return mesh;
}

/** Generate the mons pubis from its measured bilateral envelope. */
export function generateMonsPubis(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Mons pubis', referenceRegion: 'monsPubis', material: outerSkin,
    centerHeightCm: 91.16, halfWidthCm: 1.88, halfHeightCm: 2.29,
    bulgeCm: 0.20, rows: 24, columns: 22, profilePower: 0.82, ...overrides
  });
}

/** Generate one outer labial fold. */
export function generateLabiaMajora(context, side, overrides = {}) {
  if (side !== -1 && side !== 1) throw new RangeError('Labia majora side must be -1 or +1.');
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: side < 0 ? 'Labia majora left' : 'Labia majora right',
    referenceRegion: 'labiaMajora', material: outerSkin, side,
    centerXCm: 0.84, centerHeightCm: 89.03, halfWidthCm: 0.84, halfHeightCm: 0.46,
    bulgeCm: 0.16, rows: 16, columns: 12, profilePower: 0.66, ...overrides
  });
}

/** Generate one inner labial fold. */
export function generateLabiaMinora(context, side, overrides = {}) {
  if (side !== -1 && side !== 1) throw new RangeError('Labia minora side must be -1 or +1.');
  const {THREE, group, project, scale, forkZ, innerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: side < 0 ? 'Labia minora left' : 'Labia minora right',
    referenceRegion: 'labiaMinora', material: innerSkin, side,
    centerXCm: 0.30, centerHeightCm: 88.78, halfWidthCm: 0.30, halfHeightCm: 0.31,
    bulgeCm: 0.24, rows: 18, columns: 10, profilePower: 0.62, baseLiftCm: 0.012,
    ...overrides
  });
}

/** Generate the clitoral hood as an independent tapered cap. */
export function generateClitoralHood(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Clitoral hood', referenceRegion: 'clitoralHood', material: outerSkin,
    centerHeightCm: 89.45, halfWidthCm: 0.58, halfHeightCm: 0.82,
    bulgeCm: 0.29, rows: 20, columns: 14, profilePower: 0.82, baseLiftCm: 0.01,
    ...overrides
  });
}

/** Generate the glans as a distinct shallow surface detail. */
export function generateClitoris(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, innerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Clitoris', referenceRegion: 'clitoris', material: innerSkin,
    centerHeightCm: 88.98, halfWidthCm: 0.11, halfHeightCm: 0.07,
    bulgeCm: 0.079, rows: 10, columns: 8, profilePower: 0.5, baseLiftCm: 0.01,
    ...overrides
  });
}

/** Generate the urethral meatus as a subtle inset marker. */
export function generateUrethralMeatus(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, insetMaterial} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Urethral meatus', referenceRegion: 'urethralMeatus', material: insetMaterial,
    centerHeightCm: 89.25, halfWidthCm: 0.09, halfHeightCm: 0.085,
    depressionCm: 0.025, rows: 10, columns: 8, profilePower: 0.48, renderOrder: 3,
    ...overrides
  });
}

/** Generate the vestibular opening as a recessed surface, not a tunnel. */
export function generateVaginalOpening(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, openingMaterial} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Vaginal opening', referenceRegion: 'vaginalOpening', material: openingMaterial,
    centerHeightCm: 89.16, halfWidthCm: 0.32, halfHeightCm: 0.31,
    depressionCm: 0.045, rows: 18, columns: 10, profilePower: 0.54, renderOrder: 3,
    ...overrides
  });
}

/**
 * Attach nine independently generated surface parts. The returned group is not
 * inserted into body.meshes, so rest-skin, garment fitting, and XPBD inputs stay
 * unchanged. All parts are projected onto the body instance provided by DDD.
 */
export function createVulvarAnatomy({THREE: Three, bodyGroup, body, material}) {
  if (!Three || !bodyGroup || !body?.bridgeMesh?.geometry || !Array.isArray(body.meshes) || !material) {
    throw new Error('Vulvar anatomy generation needs Three.js, the DDD body, its bridge and skin material.');
  }
  bodyGroup.updateMatrixWorld(true);
  const bridgeGeometry = body.bridgeMesh.geometry;
  if (!bridgeGeometry.boundingBox) bridgeGeometry.computeBoundingBox();
  const forkZ = bridgeGeometry.boundingBox.min.z;
  if (!Number.isFinite(forkZ)) throw new Error('DDD bridge has no usable fork landmark.');
  const scale = BODY_REFERENCE_FRAME.stature / VULVAR_REFERENCE.statureCm;
  const project = makeSurfaceProjector(Three, bodyGroup, body);
  const group = new Three.Group();
  group.name = 'Procedural external anatomy';
  bodyGroup.add(group);

  const outerSkin = material;
  const innerSkin = material.clone();
  if (innerSkin.color) innerSkin.color.multiplyScalar(0.94);
  innerSkin.side = Three.DoubleSide;
  const insetMaterial = new Three.MeshPhysicalMaterial({
    color: new Three.Color(0x76575b), roughness: 0.9, metalness: 0, clearcoat: 0, side: Three.DoubleSide
  });
  const openingMaterial = new Three.MeshPhysicalMaterial({
    color: new Three.Color(0x4f393d), roughness: 0.96, metalness: 0, clearcoat: 0, side: Three.DoubleSide
  });
  const context = {THREE: Three, group, project, scale, forkZ, outerSkin, innerSkin, insetMaterial, openingMaterial};
  const parts = [];
  try {
    parts.push(generateMonsPubis(context));
    parts.push(generateLabiaMajora(context, -1), generateLabiaMajora(context, 1));
    parts.push(generateLabiaMinora(context, -1), generateLabiaMinora(context, 1));
    parts.push(generateClitoralHood(context), generateClitoris(context));
    parts.push(generateUrethralMeatus(context), generateVaginalOpening(context));
  } catch (error) {
    for (const part of parts) { part.removeFromParent(); part.geometry.dispose(); }
    group.removeFromParent();
    project.dispose();
    innerSkin.dispose();
    insetMaterial.dispose();
    openingMaterial.dispose();
    throw error;
  }
  project.dispose();
  let disposed = false;
  return {
    group, parts, partNames: parts.map(part => part.name), reference: VULVAR_REFERENCE, forkZ, scale,
    setVisible(visible) { group.visible = Boolean(visible); },
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      for (const part of parts) part.geometry.dispose();
      innerSkin.dispose();
      insetMaterial.dispose();
      openingMaterial.dispose();
    }
  };
}
