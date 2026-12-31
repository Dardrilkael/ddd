import {BODY_REFERENCE_FRAME} from './body-parameters.js';

/**
 * Independent parametric surface generators calibrated from Genesis 3 Female
 * sparse FBX blend-shape targets. No FBX vertices, faces, UVs or morph buffers
 * are imported at runtime. Generated surfaces conform to DDD's own skin.
 *
 * Studio frame: +X right, +Y anterior, +Z up.
 */
export const ANTERIOR_SURFACE_REFERENCE = Object.freeze({
  statureCm: 180,
  forkHeightCm: 86.6,
  regions: Object.freeze({
    centralFrontalPad: {
      x: [-3.478, 3.478], height: [88.764, 93.634], depth: [3.926, 8.594],
      morphPeakCm: 0.266, targets: ['SurfaceCentralFrontalPadAdjustment']
    },
    outerMedialFold: {
      x: [-1.919, 1.919], height: [88.464, 89.879], depth: [-0.908, 6.203],
      morphPeakCm: 0.197, targets: ['SurfaceOuterMedialFoldSize', 'SurfaceOuterMedialFoldShape1/2/3']
    },
    innerMedialFold: {
      x: [-0.661, 0.730], height: [88.420, 89.287], depth: [-0.394, 4.925],
      morphPeakCm: 0.692, targets: ['SurfaceInnerMedialFoldSize', 'SurfaceInnerMedialFoldShape1/2/3', 'SurfaceInnerMedialFoldThickness']
    },
    upperMedialCap: {
      x: [-0.924, 0.884], height: [88.420, 90.343], depth: [-0.531, 7.143],
      morphPeakCm: 0.717, targets: ['SurfaceUpperMedialCapDepth', 'SurfaceUpperMedialCapLength', 'SurfaceUpperMedialCapSize']
    },
    centralDetail: {
      x: [-0.151, 0.151], height: [88.849, 89.069], depth: [4.906, 5.153],
      morphPeakCm: 0.079, targets: ['SurfaceCentralDetailSize', 'SurfaceCentralDetailExpose']
    },
    lowerCentralMarker: {
      x: [-0.655, 0.273], height: [88.971, 89.452], depth: [2.747, 3.258],
      morphPeakCm: 0.149, targets: ['SurfaceDetailUrethraOpen', 'SurfaceDetailUrethraDepth']
    },
    lowerCentralRecess: {
      x: [-0.924, 1.403], height: [88.786, 89.748], depth: [-0.179, 4.138],
      morphPeakCm: 0.442, targets: ['SurfaceDetailVaginaOpeningPosition', 'SurfaceDetailOpen', 'SurfaceDetailOpen1', 'SurfaceDetailClosure']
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
function makeParametricAnteriorSampler(Three, body) {
  const evaluator = body.evaluator;
  if (typeof evaluator?.surface !== 'function') return null;
  const sourceHeightOffset = BODY_REFERENCE_FRAME.sourceHeightOffset;
  const sourceHeight = 3.92;
  const leftBoundaryU = 0.625;
  const rightBoundaryU = 0.375;
  const derivativeU = 0.00035;
  const derivativeV = 0.00035;
  const pointCache = new Map();

  function studioPoint(u, v, side) {
    const source = evaluator.surface(u, v, side, 0);
    return new Three.Vector3(source.x, source.z, source.y - sourceHeightOffset);
  }

  function sampleSide(u, v, side) {
    const point = studioPoint(u, v, side);
    const u0 = Math.max(0.001, u - derivativeU);
    const u1 = Math.min(0.999, u + derivativeU);
    const v0 = Math.max(0.001, v - derivativeV);
    const v1 = Math.min(0.999, v + derivativeV);
    const tangentU = studioPoint(u1, v, side).sub(studioPoint(u0, v, side));
    const tangentV = studioPoint(u, v1, side).sub(studioPoint(u, v0, side));
    const normal = tangentU.cross(tangentV).normalize();
    if (normal.y < 0) normal.negate();
    if (!Number.isFinite(normal.y) || Math.abs(normal.y) < 0.08) return null;
    return {point, normal, source: 'parametric-anterior'};
  }

  function invertSideX(targetX, v, side) {
    let low = side > 0 ? rightBoundaryU : 0.5;
    let high = side > 0 ? 0.5 : leftBoundaryU;
    const lowX = studioPoint(low, v, side).x;
    const highX = studioPoint(high, v, side).x;
    if (targetX < Math.min(lowX, highX) - 0.002
        || targetX > Math.max(lowX, highX) + 0.002) return null;
    const increasing = highX >= lowX;
    for (let i = 0; i < 32; i++) {
      const middle = 0.5 * (low + high);
      const x = studioPoint(middle, v, side).x;
      if ((x < targetX) === increasing) low = middle;
      else high = middle;
    }
    return sampleSide(0.5 * (low + high), v, side);
  }

  function sample(x, z) {
    const key = String(Math.round(x * 1e5)) + ':' + String(Math.round(z * 1e5));
    if (pointCache.has(key)) return pointCache.get(key);
    const height = z + sourceHeightOffset;
    const v = height / sourceHeight;
    if (v <= 0.002 || v >= 0.998) {
      pointCache.set(key, null);
      return null;
    }

    const left = sampleSide(leftBoundaryU, v, -1);
    const right = sampleSide(rightBoundaryU, v, 1);
    if (!left || !right || !(left.point.x < right.point.x)) {
      pointCache.set(key, null);
      return null;
    }

    let result;
    if (x < left.point.x) {
      result = invertSideX(x, v, -1);
    } else if (x > right.point.x) {
      result = invertSideX(x, v, 1);
    } else {
      // The two leg surfaces are separated by the bridge's narrow anterior
      // attachment gap. Interpolate between their exact medial boundary
      // curves, not between arbitrary ray hits from opposite sides.
      const t = Three.MathUtils.clamp(
        (x - left.point.x) / (right.point.x - left.point.x), 0, 1);
      const point = left.point.clone().lerp(right.point, t);
      point.x = x;
      const normal = left.normal.clone().lerp(right.normal, t).normalize();
      if (normal.y < 0) normal.negate();
      result = {point, normal, source: 'parametric-anterior'};
    }
    pointCache.set(key, result);
    return result;
  }
  return sample;
}

/** Ray-projects onto existing DDD skin, then samples its exact pelvis evaluator
 * when the anterior waist mesh has a topological gap around the anterior centerline. */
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
  const sampleAnterior = makeParametricAnteriorSampler(Three, body);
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
    if (!result && sampleAnterior) result = sampleAnterior(x, z);
    cache.set(key, result);
    return result;
  }
  project.parametricAnterior = sampleAnterior;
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
  const centerZ = spec.forkZ + (spec.centerHeightCm - ANTERIOR_SURFACE_REFERENCE.forkHeightCm) * scale;
  let projectedSamples = 0;
  let parametricSamples = 0;
  const sampleProjector = spec.parametricOnly && project.parametricAnterior
    ? project.parametricAnterior : project;

  samples[0] = sampleProjector(centerX, centerZ);
  if (samples[0]) {
    if (samples[0].source === 'parametric-anterior') parametricSamples++;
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
      const z = spec.forkZ + (height - ANTERIOR_SURFACE_REFERENCE.forkHeightCm) * scale;
      const sample = sampleProjector(x, z);
      samples[1 + (ring - 1) * ringSize + segment] = sample;
      if (sample) {
        if (sample.source === 'parametric-anterior') parametricSamples++;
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
    const z = spec.forkZ + (spec.centerHeightCm - ANTERIOR_SURFACE_REFERENCE.forkHeightCm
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
    generator: 'reference-calibrated-radial-surface-v5',
    source: 'sparse FBX morph-target point bounds and displacement magnitudes',
    referenceHeightCm: ANTERIOR_SURFACE_REFERENCE.statureCm,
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

/** Broad, softly rounded central frontal pad, using the measured bilateral target envelope. */
export function generateCentralFrontalPad(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Central frontal pad', referenceRegion: 'centralFrontalPad', material: outerSkin,
    centerHeightCm: 91.20, halfWidthCm: 3.48, halfHeightCm: 2.43,
    bulgeCm: 0.266, baseLiftCm: 0.008, profilePower: 1.85,
    radialSegments: 16, angularSegments: 48, parametricOnly: true, ...overrides
  });
}

/** One independently generated, tapered outer medial fold. */
export function generateOuterMedialFold(context, side, overrides = {}) {
  if (side !== -1 && side !== 1) throw new RangeError('Outer medial fold side must be -1 or +1.');
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: side < 0 ? 'Outer medial fold left' : 'Outer medial fold right',
    referenceRegion: 'outerMedialFold', material: outerSkin, side,
    centerXCm: 0.86, centerHeightCm: 89.17, halfWidthCm: 0.66, halfHeightCm: 0.71,
    bulgeCm: 0.197, baseLiftCm: 0.010, profilePower: 1.18,
    radialSegments: 18, angularSegments: 40, ...overrides
  });
}

/** One independently generated, narrow inner medial fold. */
export function generateInnerMedialFold(context, side, overrides = {}) {
  if (side !== -1 && side !== 1) throw new RangeError('Inner medial fold side must be -1 or +1.');
  const {THREE, group, project, scale, forkZ, innerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: side < 0 ? 'Inner medial fold left' : 'Inner medial fold right',
    referenceRegion: 'innerMedialFold', material: innerSkin, side,
    centerXCm: 0.33, centerHeightCm: 88.83, halfWidthCm: 0.23, halfHeightCm: 0.40,
    bulgeCm: 0.56, baseLiftCm: 0.012, profilePower: 1.25,
    radialSegments: 16, angularSegments: 36, ...overrides
  });
}

/** Tapered upper medial cap surface, shaped by the reference depth and length targets. */
export function generateUpperMedialCap(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, outerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Upper medial cap', referenceRegion: 'upperMedialCap', material: outerSkin,
    centerHeightCm: 89.38, halfWidthCm: 0.90, halfHeightCm: 0.82,
    bulgeCm: 0.56, baseLiftCm: 0.009, profilePower: 1.55,
    radialSegments: 18, angularSegments: 40, ...overrides
  });
}

/** Distinct shallow glans form. */
export function generateCentralDetail(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, innerSkin} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Central detail', referenceRegion: 'centralDetail', material: innerSkin,
    centerHeightCm: 88.96, halfWidthCm: 0.15, halfHeightCm: 0.11,
    bulgeCm: 0.079, baseLiftCm: 0.014, profilePower: 1.1,
    radialSegments: 10, angularSegments: 28, ...overrides
  });
}

/** Small meatal feature, kept separate from the surrounding vestibular surface. */
export function generateLowerCentralMarker(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, insetMaterial} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Lower central marker', referenceRegion: 'lowerCentralMarker', material: insetMaterial,
    centerHeightCm: 89.30, halfWidthCm: 0.11, halfHeightCm: 0.12,
    recess: true, centerLiftCm: 0.016, rimLiftCm: 0.046,
    radialSegments: 10, angularSegments: 28, renderOrder: 3, ...overrides
  });
}

/** Small recessed vestibular opening, not a broad rectangular dark overlay. */
export function generateLowerCentralRecess(context, overrides = {}) {
  const {THREE, group, project, scale, forkZ, openingMaterial} = context;
  return createPart(THREE, group, project, scale, {
    forkZ, name: 'Lower central recess', referenceRegion: 'lowerCentralRecess', material: openingMaterial,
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
export function createAnteriorSurfaceDetails({THREE: Three, bodyGroup, body, material}) {
  if (!Three || !bodyGroup || !body?.bridgeMesh?.geometry || !Array.isArray(body.meshes) || !material) {
    throw new Error('Anterior surface anatomy generation needs Three.js, the DDD body, its bridge and skin material.');
  }
  bodyGroup.updateMatrixWorld(true);
  const bridgeGeometry = body.bridgeMesh.geometry;
  if (!bridgeGeometry.boundingBox) bridgeGeometry.computeBoundingBox();
  const forkZ = bridgeGeometry.boundingBox.min.z;
  if (!Number.isFinite(forkZ)) throw new Error('DDD bridge has no usable fork landmark.');
  const scale = BODY_REFERENCE_FRAME.stature / ANTERIOR_SURFACE_REFERENCE.statureCm;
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
    parts.push(generateCentralFrontalPad(context));
    parts.push(generateOuterMedialFold(context, -1), generateOuterMedialFold(context, 1));
    parts.push(generateInnerMedialFold(context, -1), generateInnerMedialFold(context, 1));
    parts.push(generateUpperMedialCap(context), generateCentralDetail(context));
    parts.push(generateLowerCentralMarker(context), generateLowerCentralRecess(context));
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
    reference: ANTERIOR_SURFACE_REFERENCE,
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
