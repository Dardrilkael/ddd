import {BODY_REFERENCE_FRAME} from './body-parameters.js';

/**
 * Independent parametric surface generators calibrated from Genesis 3 Female
 * sparse FBX blend-shape targets. No FBX vertices, faces, UVs or morph buffers
 * are imported at runtime. Generated surfaces conform to DDD's own skin.
 *
 * Studio frame: +X right, +Y anterior, +Z up.
 */
export const VULVAR_REFERENCE = Object.freeze({
  statureCm: 180,
  forkHeightCm: 86.6,
  regions: Object.freeze({
    monsPubis: {
      x: [-3.478, 3.478], height: [88.764, 93.634], depth: [3.926, 8.594],
      morphPeakCm: 0.266, targets: ['PBMGensMonsPubisAdjustment']
    },
    labiaMajora: {
      x: [-1.919, 1.919], height: [88.464, 89.879], depth: [-0.908, 6.203],
      morphPeakCm: 0.197, targets: ['PBMGensLabiaMajoraSize', 'PBMGensLabiaMajoraShape1/2/3']
    },
    labiaMinora: {
      x: [-0.661, 0.730], height: [88.420, 89.287], depth: [-0.394, 4.925],
      morphPeakCm: 0.692, targets: ['PBMGensLabiaMinoraSize', 'PBMGensLabiaMinoraShape1/2/3', 'PBMGensLabiaMinoraThickness']
    },
    clitoralHood: {
      x: [-0.924, 0.884], height: [88.420, 90.343], depth: [-0.531, 7.143],
      morphPeakCm: 0.717, targets: ['PBMGensClitoralHoodDepth', 'PBMGensClitoralHoodLength', 'PBMGensClitoralHoodSize']
    },
    clitoris: {
      x: [-0.151, 0.151], height: [88.849, 89.069], depth: [4.906, 5.153],
      morphPeakCm: 0.079, targets: ['PBMGensGlansClitorisSize', 'PBMGensGlansClitorisExpose']
    },
    urethralMeatus: {
      x: [-0.655, 0.273], height: [88.971, 89.452], depth: [2.747, 3.258],
      morphPeakCm: 0.149, targets: ['PBMGensUrethraOpen', 'PBMGensUrethraDepth']
    },
    vaginalOpening: {
      x: [-0.924, 1.403], height: [88.786, 89.748], depth: [-0.179, 4.138],
      morphPeakCm: 0.442, targets: ['PBMGensVaginaOpeningPosition', 'PBMGensOpen', 'PBMGensOpen1', 'PBMGensClosure']
    }
  })
});

function makeQueryMeshes(Three, meshes) {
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

/** Ray-projects a local (X,Z) sample onto the front-most DDD skin surface. */
function makeParametricPelvisSampler(Three, body) {
  const evaluator = body.evaluator;
  if (typeof evaluator?.samplePelvis !== 'function'
      || typeof evaluator?.sampleTorso !== 'function'
      || !Number.isFinite(evaluator.config?.lowerAbdomenY)) return null;

  const topHeight = 3.92;
  const lowerHeight = evaluator.config.lowerAbdomenY;
  if (Math.abs(lowerHeight - topHeight) < 1e-6) return null;
  const pelvisWidth = Number.isFinite(body.bodyParameters?.pelvisWidth)
    ? body.bodyParameters.pelvisWidth : 1;
  const pelvisDepth = Number.isFinite(body.bodyParameters?.pelvisDepth)
    ? body.bodyParameters.pelvisDepth : 1;
  const sourceHeightOffset = BODY_REFERENCE_FRAME.sourceHeightOffset;
  const rowCenters = new Map();
  const pointCache = new Map();

  const remappedAngle = u => {
    const signed = u * 2 - 1;
    const magnitude = Math.abs(signed);
    return Math.sign(signed) * (magnitude < 0.32
      ? magnitude / 0.32 * 0.26
      : 0.26 + (magnitude - 0.32) / 0.68 * (Math.PI - 0.26));
  };
  const angleAt = (u, v) => Three.MathUtils.lerp((u - 0.5) * Math.PI * 2, remappedAngle(u), v);

  function sourcePointAtU(height, v, dimensions, u) {
    const angle = angleAt(u, v);
    return evaluator.samplePelvis(height, Math.sin(angle), Math.cos(angle), dimensions);
  }

  function centerForRow(height, v, dimensions) {
    const key = String(Math.round(height * 1e6));
    if (rowCenters.has(key)) return rowCenters.get(key);
    let centerX = 0, centerDepth = 0;
    const angularSegments = 168;
    for (let column = 0; column < angularSegments; column++) {
      const point = sourcePointAtU(height, v, dimensions, column / angularSegments);
      centerX += point.x;
      centerDepth += point.z;
    }
    const center = {x: centerX / angularSegments, depth: centerDepth / angularSegments};
    rowCenters.set(key, center);
    return center;
  }

  function pointAt(x, studioZ) {
    const key = String(Math.round(x * 1e5)) + ':' + String(Math.round(studioZ * 1e5));
    if (pointCache.has(key)) return pointCache.get(key);
    const height = studioZ + sourceHeightOffset;
    const v = (height - topHeight) / (lowerHeight - topHeight);
    if (v < -0.002 || v > 1.002) {
      pointCache.set(key, null);
      return null;
    }
    const clampedV = Three.MathUtils.clamp(v, 0, 1);
    const dimensions = evaluator.sampleTorso(height);
    if (!dimensions || !(dimensions.width > 1e-5)) {
      pointCache.set(key, null);
      return null;
    }

    // Invert the exact angle remap used by createPelvisGeometry. This makes
    // the fallback sample the same continuous Hermite surface as the waist
    // mesh, rather than an approximate ellipse or a nearest-neighbour smear.
    const center = centerForRow(height, clampedV, dimensions);
    const sourceX = center.x + (x - center.x) / pelvisWidth;
    let low = 0.25, high = 0.75;
    for (let i = 0; i < 36; i++) {
      const middle = 0.5 * (low + high);
      const angle = angleAt(middle, clampedV);
      const sampleX = dimensions.width * Math.sin(angle);
      if (sampleX < sourceX) low = middle;
      else high = middle;
    }
    const u = 0.5 * (low + high);
    const source = sourcePointAtU(height, clampedV, dimensions, u);
    const local = new Three.Vector3(
      center.x + (source.x - center.x) * pelvisWidth,
      center.depth + (source.z - center.depth) * pelvisDepth,
      source.y - sourceHeightOffset
    );
    pointCache.set(key, local);
    return local;
  }

  function sample(x, z) {
    const point = pointAt(x, z);
    if (!point) return null;
    const step = 0.0015;
    const left = pointAt(x - step, z);
    const right = pointAt(x + step, z);
    const below = pointAt(x, z - step);
    const above = pointAt(x, z + step);
    if (!left || !right || !below || !above) return null;
    const tangentX = right.clone().sub(left);
    const tangentHeight = above.clone().sub(below);
    const normal = tangentHeight.cross(tangentX).normalize();
    if (normal.y < 0) normal.negate();
    if (!Number.isFinite(normal.y) || Math.abs(normal.y) < 0.12) return null;
    return {point: point.clone(), normal, source: 'parametric-pelvis'};
  }
  return sample;
}

/** Ray-projects onto existing DDD skin, then samples its exact pelvis evaluator
 * when the anterior waist mesh has a topological gap around the pubic midline. */
function makeSurfaceProjector(Three, bodyGroup, body) {
  const query = makeQueryMeshes(Three, body.meshes);
  const raycaster = new Three.Raycaster();
  raycaster.near = 0;
  raycaster.far = 32;
  const originY = 3;
  const originWorld = bodyGroup.localToWorld(new Three.Vector3(0, originY, 0));
  const direction = bodyGroup.localToWorld(new Three.Vector3(0, originY - 1, 0))
    .sub(originWorld).normalize();
  const normalMatrix = new Three.Matrix3();
  const samplePelvis = makeParametricPelvisSampler(Three, body);
  const cache = new Map();

  function project(x, z) {
    const key = String(Math.round(x * 100000)) + ':' + String(Math.round(z * 100000));
    if (cache.has(key)) return cache.get(key);
    const origin = bodyGroup.localToWorld(new Three.Vector3(x, originY, z));
    raycaster.set(origin, direction);
    const hits = raycaster.intersectObjects(query.proxies, false);
    let result = null;
    for (const hit of hits) {
      if (!hit.face) continue;
      const worldNormal = hit.face.normal.clone()
        .applyMatrix3(normalMatrix.getNormalMatrix(hit.object.matrixWorld)).normalize();
      const point = bodyGroup.worldToLocal(hit.point.clone());
      const normal = bodyGroup.worldToLocal(hit.point.clone().add(worldNormal))
        .sub(point).normalize();
      if (Math.abs(normal.y) < 0.12) continue;
      if (normal.y < 0) normal.negate();
      result = {point, normal, source: 'raycast'};
      break;
    }
    if (!result && samplePelvis) result = samplePelvis(x, z);
    cache.set(key, result);
    return result;
  }
  project.dispose = query.dispose;
  return project;
}

function buildRadialPatch(Three, project, scale, spec) {
  const radialSegments = spec.radialSegments ?? 12;
  const angularSegments = spec.angularSegments ?? 40;
  const ringSize = angularSegments;
  const layerSize = 1 + radialSegments * ringSize;
  const positions = new Float32Array(layerSize * 2 * 3);
  const indices = [];
  const samples = new Array(layerSize);
  const side = spec.side ?? 1;
  const centerX = (spec.centerXCm ?? 0) * side * scale;
  const centerZ = spec.forkZ + (spec.centerHeightCm - VULVAR_REFERENCE.forkHeightCm) * scale;
  let projectedSamples = 0;
  let parametricSamples = 0;

  samples[0] = project(centerX, centerZ);
  if (samples[0]) {
    if (samples[0].source === 'parametric-pelvis') parametricSamples++;
    else projectedSamples++;
  }
  for (let ring = 1; ring <= radialSegments; ring++) {
    const radius = ring / radialSegments;
    for (let segment = 0; segment < angularSegments; segment++) {
      const angle = segment / angularSegments * Math.PI * 2;
      const x = centerX + side * Math.cos(angle) * spec.halfWidthCm * scale * radius;
      const height = spec.centerHeightCm
        + Math.sin(angle) * spec.halfHeightCm * radius
        + (spec.heightCurveCm ?? 0) * Math.cos(angle) * Math.cos(angle) * radius;
      const z = spec.forkZ + (height - VULVAR_REFERENCE.forkHeightCm) * scale;
      const sample = project(x, z);
      samples[1 + (ring - 1) * ringSize + segment] = sample;
      if (sample) {
        if (sample.source === 'parametric-pelvis') parametricSamples++;
        else projectedSamples++;
      }
    }
  }

  const valid = samples.filter(Boolean);
  if (valid.length < layerSize * 0.92) {
    throw new Error(spec.name + ' projection coverage too low: '
      + valid.length + '/' + layerSize + ' samples hit DDD skin.');
  }

  // Fill only isolated ray misses from a nearby valid sample. Never collapse an
  // entire row to one anchor; the old fallback was the source of long sliver faces.
  const maximumFallbackDistance = 0.12 * scale;
  let fallbackSamples = 0;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i]) continue;
    const ring = i === 0 ? 0 : Math.floor((i - 1) / ringSize) + 1;
    const segment = i === 0 ? 0 : (i - 1) % ringSize;
    const angle = segment / angularSegments * Math.PI * 2;
    const radius = ring / radialSegments;
    const x = centerX + side * Math.cos(angle) * spec.halfWidthCm * scale * radius;
    const z = spec.forkZ + (spec.centerHeightCm - VULVAR_REFERENCE.forkHeightCm
      + Math.sin(angle) * spec.halfHeightCm * radius) * scale;
    let nearest = null, distance = Infinity;
    for (const candidate of valid) {
      const d = candidate.point.distanceToSquared(new Three.Vector3(x, candidate.point.y, z));
      if (d < distance) { distance = d; nearest = candidate; }
    }
    if (!nearest || Math.sqrt(distance) > maximumFallbackDistance) {
      throw new Error(spec.name + ' has a raycast hole too large to interpolate safely.');
    }
    samples[i] = nearest;
    fallbackSamples++;
  }

  const bulge = (spec.bulgeCm ?? 0) * scale;
  const baseLift = (spec.baseLiftCm ?? 0.012) * scale;
  const backInset = (spec.backInsetCm ?? 0.035) * scale;
  const profilePower = spec.profilePower ?? 1.35;

  for (let i = 0; i < layerSize; i++) {
    const ring = i === 0 ? 0 : Math.floor((i - 1) / ringSize) + 1;
    const radius = ring / radialSegments;
    const sample = samples[i];
    const envelope = Math.pow(Math.max(0, 1 - radius * radius), profilePower);
    let outwardOffset;
    if (spec.recess) {
      const centerLift = (spec.centerLiftCm ?? 0.018) * scale;
      const rimLift = (spec.rimLiftCm ?? 0.045) * scale;
      outwardOffset = centerLift * envelope + rimLift * (1 - envelope);
    } else {
      outwardOffset = baseLift + bulge * envelope;
    }
    sample.point.clone().addScaledVector(sample.normal, outwardOffset)
      .toArray(positions, i * 3);
    sample.point.clone().addScaledVector(sample.normal, outwardOffset - backInset)
      .toArray(positions, (layerSize + i) * 3);
  }

  const orient = side < 0 ? -1 : 1;
  const pushFront = (a, b, c) => {
    if (orient > 0) indices.push(a, b, c);
    else indices.push(a, c, b);
  };
  const pushBack = (a, b, c) => {
    if (orient > 0) indices.push(layerSize + a, layerSize + c, layerSize + b);
    else indices.push(layerSize + a, layerSize + b, layerSize + c);
  };
  const ringIndex = (ring, segment) => 1 + (ring - 1) * ringSize + segment % ringSize;

  for (let segment = 0; segment < angularSegments; segment++) {
    const current = ringIndex(1, segment);
    const next = ringIndex(1, segment + 1);
    pushFront(0, next, current);
    pushBack(0, next, current);
  }
  for (let ring = 2; ring <= radialSegments; ring++) {
    for (let segment = 0; segment < angularSegments; segment++) {
      const inner = ringIndex(ring - 1, segment);
      const innerNext = ringIndex(ring - 1, segment + 1);
      const outer = ringIndex(ring, segment);
      const outerNext = ringIndex(ring, segment + 1);
      pushFront(inner, outerNext, outer);
      pushFront(inner, innerNext, outerNext);
      pushBack(inner, outerNext, outer);
      pushBack(inner, innerNext, outerNext);
    }
  }
  for (let segment = 0; segment < angularSegments; segment++) {
    const a = ringIndex(radialSegments, segment);
    const b = ringIndex(radialSegments, segment + 1);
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
    generator: 'reference-calibrated-radial-surface-v3',
    source: 'sparse FBX morph-target point bounds and displacement magnitudes',
    referenceHeightCm: VULVAR_REFERENCE.statureCm,
    measuredRegion: spec.referenceRegion,
    projectedSamples,
    parametricSamples,
    fallbackSamples,
    radialSegments,
    angularSegments,
    independentSurface: true
  };
  return geometry;
}

function createPart(Three, group, project, scale, spec) {
  const geometry = buildRadialPatch(Three, project, scale, spec);
  const mesh = new Three.Mesh(geometry, spec.material);
  mesh.name = spec.name;
  mesh.castShadow = !spec.recess;
  mesh.receiveShadow = !spec.recess;
  mesh.frustumCulled = false;
  mesh.renderOrder = spec.renderOrder ?? 2;
  mesh.userData.procedural = geometry.userData.procedural;
  group.add(mesh);
  return mesh;
}

/** Broad, softly rounded mons pubis, using the measured bilateral target envelope. */
export function generateMonsPubis(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Mons pubis', referenceRegion: 'monsPubis', material: outerSkin,
    centerHeightCm: 91.20, halfWidthCm: 3.48, halfHeightCm: 2.43,
    bulgeCm: 0.266, baseLiftCm: 0.008, profilePower: 1.85,
    radialSegments: 16, angularSegments: 48, ...overrides
  });
}

/** One independently generated, tapered outer labial fold. */
export function generateLabiaMajora(context, side, overrides = {}) {
  if (side !== -1 && side !== 1) throw new RangeError('Labia majora side must be -1 or +1.');
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: side < 0 ? 'Labia majora left' : 'Labia majora right',
    referenceRegion: 'labiaMajora', material: outerSkin, side,
    centerXCm: 0.86, centerHeightCm: 89.17, halfWidthCm: 0.66, halfHeightCm: 0.71,
    bulgeCm: 0.197, baseLiftCm: 0.010, profilePower: 1.18,
    radialSegments: 18, angularSegments: 40, ...overrides
  });
}

/** One independently generated, narrow inner labial fold. */
export function generateLabiaMinora(context, side, overrides = {}) {
  if (side !== -1 && side !== 1) throw new RangeError('Labia minora side must be -1 or +1.');
  const {THREE, group, project, scale, forkZ, innerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: side < 0 ? 'Labia minora left' : 'Labia minora right',
    referenceRegion: 'labiaMinora', material: innerSkin, side,
    centerXCm: 0.33, centerHeightCm: 88.83, halfWidthCm: 0.23, halfHeightCm: 0.40,
    bulgeCm: 0.56, baseLiftCm: 0.012, profilePower: 1.25,
    radialSegments: 16, angularSegments: 36, ...overrides
  });
}

/** Tapered clitoral hood surface, shaped by the reference depth and length targets. */
export function generateClitoralHood(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Clitoral hood', referenceRegion: 'clitoralHood', material: outerSkin,
    centerHeightCm: 89.38, halfWidthCm: 0.90, halfHeightCm: 0.82,
    bulgeCm: 0.56, baseLiftCm: 0.009, profilePower: 1.55,
    radialSegments: 18, angularSegments: 40, ...overrides
  });
}

/** Distinct shallow glans form. */
export function generateClitoris(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, innerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Clitoris', referenceRegion: 'clitoris', material: innerSkin,
    centerHeightCm: 88.96, halfWidthCm: 0.15, halfHeightCm: 0.11,
    bulgeCm: 0.079, baseLiftCm: 0.014, profilePower: 1.1,
    radialSegments: 10, angularSegments: 28, ...overrides
  });
}

/** Small meatal feature, kept separate from the surrounding vestibular surface. */
export function generateUrethralMeatus(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, insetMaterial} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Urethral meatus', referenceRegion: 'urethralMeatus', material: insetMaterial,
    centerHeightCm: 89.30, halfWidthCm: 0.11, halfHeightCm: 0.12,
    recess: true, centerLiftCm: 0.016, rimLiftCm: 0.046,
    radialSegments: 10, angularSegments: 28, renderOrder: 3, ...overrides
  });
}

/** Small recessed vestibular opening, not a broad rectangular dark overlay. */
export function generateVaginalOpening(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, openingMaterial} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Vaginal opening', referenceRegion: 'vaginalOpening', material: openingMaterial,
    centerHeightCm: 89.24, halfWidthCm: 0.27, halfHeightCm: 0.37,
    recess: true, centerLiftCm: 0.012, rimLiftCm: 0.038,
    radialSegments: 12, angularSegments: 32, renderOrder: 3, ...overrides
  });
}

/**
 * Attach seven generator families (nine meshes) without changing the base
 * geometry arrays. The generated group is deliberately not inserted into
 * body.meshes, preserving garment and XPBD rest-surface selection.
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
  if (innerSkin.color) innerSkin.color.multiplyScalar(0.965);
  innerSkin.side = Three.DoubleSide;
  const insetMaterial = new Three.MeshPhysicalMaterial({
    color: new Three.Color(0x946f76), roughness: 0.94, metalness: 0,
    transparent: true, opacity: 0.58, depthWrite: false, side: Three.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1
  });
  const openingMaterial = new Three.MeshPhysicalMaterial({
    color: new Three.Color(0x805b63), roughness: 0.96, metalness: 0,
    transparent: true, opacity: 0.46, depthWrite: false, side: Three.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1
  });
  const context = {
    THREE: Three, group, project, scale, forkZ,
    outerSkin, innerSkin, insetMaterial, openingMaterial
  };
  const parts = [];
  try {
    parts.push(generateMonsPubis(context));
    parts.push(generateLabiaMajora(context, -1), generateLabiaMajora(context, 1));
    parts.push(generateLabiaMinora(context, -1), generateLabiaMinora(context, 1));
    parts.push(generateClitoralHood(context), generateClitoris(context));
    parts.push(generateUrethralMeatus(context), generateVaginalOpening(context));
  } catch (error) {
    for (const part of parts) {
      part.removeFromParent();
      part.geometry.dispose();
    }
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
    group,
    parts,
    partNames: parts.map(part => part.name),
    reference: VULVAR_REFERENCE,
    forkZ,
    scale,
    projection: parts.map(part => ({
      name: part.name,
      projected: part.userData.procedural.projectedSamples,
      parametric: part.userData.procedural.parametricSamples,
      fallback: part.userData.procedural.fallbackSamples
    })),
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
