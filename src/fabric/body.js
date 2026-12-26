import * as THREE from 'three';
import {sampleProfile} from './profile-spline.js';

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

const THIGH_PROFILE = [
  [0.00, 0.382, 0.302], [0.16, 0.382, 0.302], [0.34, 0.355, 0.280],
  [0.58, 0.315, 0.250], [0.82, 0.266, 0.211], [1.00, 0.238, 0.188]
];
const CALF_PROFILE = [
  [0.00, 0.238, 0.188], [0.18, 0.268, 0.210], [0.38, 0.292, 0.228],
  [0.55, 0.276, 0.216], [0.76, 0.205, 0.162], [0.94, 0.132, 0.108],
  [1.00, 0.116, 0.096]
];

function smoothMin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function ellipsoidDistance(x, y, z, rx, ry, rz) {
  const qx = x / rx, qy = y / ry, qz = z / rz;
  const k0 = Math.hypot(qx, qy, qz);
  const k1 = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
  return k1 > 1e-8 ? k0 * (k0 - 1) / k1 : -Math.min(rx, ry, rz);
}

function roundedEllipticCylinder(x, y, z, rx, ry, z0, z1, bevel) {
  const radial = (Math.hypot(x / rx, y / ry) - 1) * Math.min(rx, ry);
  const cap = Math.max(z0 - z, z - z1);
  const outside = Math.hypot(Math.max(radial, 0), Math.max(cap, 0));
  return outside + Math.min(Math.max(radial, cap), 0) - bevel;
}

function legDistance(x, y, z, side) {
  const hipZ = -0.40;
  const kneeZ = -1.95;
  const ankleZ = -3.53;
  let rx, ry, along;
  if (z >= kneeZ) {
    along = clamp((hipZ - z) / (hipZ - kneeZ), 0, 1);
    rx = sampleProfile(along, THIGH_PROFILE, 1);
    ry = sampleProfile(along, THIGH_PROFILE, 2);
  } else {
    along = clamp((kneeZ - z) / (kneeZ - ankleZ), 0, 1);
    rx = sampleProfile(along, CALF_PROFILE, 1);
    ry = sampleProfile(along, CALF_PROFILE, 2);
  }

  const centerX = side * (0.52 + 0.055 * (z < kneeZ ? 1 : along));
  const dx = x - centerX;
  const dy = y + 0.005;
  const radial = (Math.hypot(dx / rx, dy / ry) - 1) * Math.min(rx, ry);
  const cap = Math.max(z - hipZ, ankleZ - z);
  const outside = Math.hypot(Math.max(radial, 0), Math.max(cap, 0));
  return outside + Math.min(Math.max(radial, cap), 0) - 0.018;
}

function marchingTetrahedra(field, bounds, step) {
  const nx = Math.ceil((bounds.max[0] - bounds.min[0]) / step) + 1;
  const ny = Math.ceil((bounds.max[1] - bounds.min[1]) / step) + 1;
  const nz = Math.ceil((bounds.max[2] - bounds.min[2]) / step) + 1;
  const sx = (bounds.max[0] - bounds.min[0]) / (nx - 1);
  const sy = (bounds.max[1] - bounds.min[1]) / (ny - 1);
  const sz = (bounds.max[2] - bounds.min[2]) / (nz - 1);
  const plane = nx * ny;
  const nodeCount = plane * nz;
  const values = new Float32Array(nodeCount);
  const nodeIndex = (i, j, k) => (k * ny + j) * nx + i;

  for (let k = 0; k < nz; k++) {
    const z = bounds.min[2] + k * sz;
    for (let j = 0; j < ny; j++) {
      const y = bounds.min[1] + j * sy;
      for (let i = 0; i < nx; i++) {
        values[nodeIndex(i, j, k)] = field(bounds.min[0] + i * sx, y, z);
      }
    }
  }

  const vertices = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const edgeVertices = new Map();
  const nodePoint = node => {
    const i = node % nx;
    const j = Math.floor(node / nx) % ny;
    const k = Math.floor(node / plane);
    return [
      bounds.min[0] + i * sx,
      bounds.min[1] + j * sy,
      bounds.min[2] + k * sz
    ];
  };
  const edgeVertex = (a, b) => {
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    const key = low * nodeCount + high;
    const cached = edgeVertices.get(key);
    if (cached !== undefined) return cached;

    const va = values[a], vb = values[b];
    const t = clamp(va / (va - vb), 0, 1);
    const pa = nodePoint(a), pb = nodePoint(b);
    const x = lerp(pa[0], pb[0], t);
    const y = lerp(pa[1], pb[1], t);
    const z = lerp(pa[2], pb[2], t);
    const e = step * 0.32;
    const gx = field(x + e, y, z) - field(x - e, y, z);
    const gy = field(x, y + e, z) - field(x, y - e, z);
    const gz = field(x, y, z + e) - field(x, y, z - e);
    const magnitude = Math.hypot(gx, gy, gz) || 1;
    const index = vertices.length / 3;
    vertices.push(x, y, z);
    normals.push(gx / magnitude, gy / magnitude, gz / magnitude);
    uvs.push(
      Math.atan2(y, x) / (Math.PI * 2) + 0.5,
      (z - bounds.min[2]) / (bounds.max[2] - bounds.min[2])
    );
    edgeVertices.set(key, index);
    return index;
  };

  const addTriangle = (a, b, c) => {
    const ao = a * 3, bo = b * 3, co = c * 3;
    const abx = vertices[bo] - vertices[ao];
    const aby = vertices[bo + 1] - vertices[ao + 1];
    const abz = vertices[bo + 2] - vertices[ao + 2];
    const acx = vertices[co] - vertices[ao];
    const acy = vertices[co + 1] - vertices[ao + 1];
    const acz = vertices[co + 2] - vertices[ao + 2];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    const nxAvg = normals[ao] + normals[bo] + normals[co];
    const nyAvg = normals[ao + 1] + normals[bo + 1] + normals[co + 1];
    const nzAvg = normals[ao + 2] + normals[bo + 2] + normals[co + 2];
    if (cx * nxAvg + cy * nyAvg + cz * nzAvg < 0) indices.push(a, c, b);
    else indices.push(a, b, c);
  };

  const tetrahedra = [
    [0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6],
    [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6]
  ];
  const cornerOffsets = [
    0, 1, nx + 1, nx,
    plane, plane + 1, plane + nx + 1, plane + nx
  ];

  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const base = nodeIndex(i, j, k);
        const cube = cornerOffsets.map(offset => base + offset);
        let minimum = Infinity, maximum = -Infinity;
        for (const node of cube) {
          minimum = Math.min(minimum, values[node]);
          maximum = Math.max(maximum, values[node]);
        }
        if (minimum >= 0 || maximum < 0) continue;

        for (const tetra of tetrahedra) {
          const inside = [], outside = [];
          for (const corner of tetra) {
            const node = cube[corner];
            (values[node] < 0 ? inside : outside).push(node);
          }
          if (inside.length === 0 || inside.length === 4) continue;

          if (inside.length === 1) {
            const a = inside[0];
            addTriangle(
              edgeVertex(a, outside[0]),
              edgeVertex(a, outside[1]),
              edgeVertex(a, outside[2])
            );
          } else if (inside.length === 3) {
            const a = outside[0];
            addTriangle(
              edgeVertex(a, inside[0]),
              edgeVertex(a, inside[2]),
              edgeVertex(a, inside[1])
            );
          } else {
            const a = inside[0], b = inside[1];
            const c = outside[0], d = outside[1];
            const ac = edgeVertex(a, c);
            const ad = edgeVertex(a, d);
            const bc = edgeVertex(b, c);
            const bd = edgeVertex(b, d);
            addTriangle(ac, ad, bd);
            addTriangle(ac, bd, bc);
          }
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.surfaceGenerator = 'signed-distance field + marching tetrahedra';
  geometry.userData.grid = {nx, ny, nz, step: Math.max(sx, sy, sz)};
  return geometry;
}

function createAttachmentRig(Three, bodyGroup) {
  const pelvis = new Three.Group();
  pelvis.name = 'Procedural skirt waist anchor';
  pelvis.position.set(0, 0, 0.52);
  bodyGroup.add(pelvis);

  const rigRoot = new Three.Group();
  rigRoot.name = 'Procedural leg attachment root';
  bodyGroup.add(rigRoot);
  const jointRegistry = new Map();

  for (const side of [-1, 1]) {
    const label = side < 0 ? 'Left' : 'Right';
    const hip = new Three.Group();
    hip.name = label + ' hip';
    hip.position.set(side * 0.52, 0, -0.40);
    rigRoot.add(hip);

    const knee = new Three.Group();
    knee.name = label + ' knee';
    knee.position.set(side * 0.055, 0, -1.55);
    hip.add(knee);

    const ankle = new Three.Group();
    ankle.name = label + ' ankle';
    ankle.position.set(0, 0, -1.58);
    knee.add(ankle);

    jointRegistry.set(label + ' hip', {name: label + ' hip', pivot: hip});
    jointRegistry.set(label + ' knee', {name: label + ' knee', pivot: knee});
    jointRegistry.set(label + ' ankle', {name: label + ' ankle', pivot: ankle});
  }

  return {pelvis, rigRoot, rig: {jointRegistry}, jointRegistry};
}

/**
 * Build the visible body from analytic distance fields and extract its
 * indexed surface during page startup. The continuous waist/torso loft extends
 * above the usual view crop, avoiding the flat, cut-off waist seen in the
 * earlier lower-body-only blockout. No GLB or precomputed vertex asset is
 * loaded. The transform-only rig is separate and exists solely to attach
 * procedural garments to stable anatomical landmarks.
 */
export function createProceduralLowerBody({
  THREE: Three = THREE,
  bodyGroup,
  material,
  voxelStep = 0.064,
}) {
  if (!bodyGroup) throw new Error('createProceduralLowerBody requires a bodyGroup.');
  if (!material) throw new Error('createProceduralLowerBody requires a skin material.');
  if (!Number.isFinite(voxelStep) || voxelStep < 0.025 || voxelStep > 0.12) {
    throw new RangeError('voxelStep must be between 0.025 and 0.12 model units.');
  }

  const geometry = marchingTetrahedra(lowerBodyDistance, {
    min: [-1.25, -0.83, -3.93],
    max: [1.25, 0.92, 3.68]
  }, voxelStep);

  if (geometry.getAttribute('position').count === 0 || geometry.index.count === 0) {
    geometry.dispose();
    throw new Error('The procedural lower-body field did not produce a surface.');
  }

  const bodyMesh = new Three.Mesh(geometry, material);
  bodyMesh.name = 'Procedural lower body · runtime implicit surface';
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  bodyMesh.frustumCulled = false;
  bodyMesh.userData.procedural = {
    method: 'signed-distance field / marching tetrahedra',
    generatedAtRuntime: true,
    voxelStep,
    vertexCount: geometry.getAttribute('position').count,
    triangleCount: geometry.index.count / 3
  };
  bodyGroup.add(bodyMesh);

  const anchors = createAttachmentRig(Three, bodyGroup);
  bodyGroup.updateMatrixWorld(true);
  let disposed = false;

  return {
    bodyMesh,
    geometry,
    pelvis: anchors.pelvis,
    rig: anchors.rig,
    jointRegistry: anchors.jointRegistry,
    dispose() {
      if (disposed) return;
      disposed = true;
      bodyMesh.removeFromParent();
      geometry.dispose();
      anchors.pelvis.removeFromParent();
      anchors.rigRoot.removeFromParent();
    }
  };
}

const BODY_Z_MIN = -0.82;
const BODY_Z_MAX = 3.68;
const BODY_PROFILE = [
  [0.00, 0.70, 0.48, -0.015],
  [0.06, 0.80, 0.55, -0.015],
  [0.14, 0.92, 0.61, -0.005],
  [0.22, 0.93, 0.61,  0.005],
  [0.31, 0.81, 0.56,  0.020],
  [0.40, 0.66, 0.49,  0.025],
  [0.49, 0.56, 0.43,  0.015],
  [0.60, 0.57, 0.44,  0.000],
  [0.72, 0.66, 0.48, -0.010],
  [0.84, 0.78, 0.52, -0.015],
  [1.00, 0.73, 0.48, -0.015]
];

function ellipticalLoftDistance(x, y, z) {
  const t = clamp((z - BODY_Z_MIN) / (BODY_Z_MAX - BODY_Z_MIN), 0, 1);
  const rx = sampleProfile(t, BODY_PROFILE, 1);
  const ry = sampleProfile(t, BODY_PROFILE, 2);
  const centerY = sampleProfile(t, BODY_PROFILE, 3);
  const radial = (Math.hypot(x / rx, (y - centerY) / ry) - 1) * Math.min(rx, ry);
  const cap = Math.max(BODY_Z_MIN - z, z - BODY_Z_MAX);
  const outside = Math.hypot(Math.max(radial, 0), Math.max(cap, 0));
  return outside + Math.min(Math.max(radial, cap), 0) - 0.025;
}

export function lowerBodyDistance(x, y, z) {
  const smoothUnion = (a, b, k) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.min(a, b) - h * h * k * 0.25;
  };

  // One continuous loft replaces the former waist cylinder + pelvis ellipsoid.
  // Its upper section continues beyond the normal camera crop so no flat waist
  // cap is visible; the hip-to-waist silhouette is controlled by one profile.
  let body = ellipticalLoftDistance(x, y, z);

  body = smoothUnion(body, legDistance(x, y, z, -1), 0.14);
  body = smoothUnion(body, legDistance(x, y, z, 1), 0.14);

  for (const side of [-1, 1]) {
    const footX = side * 0.575;
    body = smoothUnion(body, ellipsoidDistance(x - footX, y - 0.17, z + 3.525, 0.174, 0.405, 0.142), 0.060);

    // The largest toe is always on the medial side of each foot.
    const toeOffsets = [-0.14, -0.07, 0.0, 0.07, 0.14];
    const toeRadii = [0.060, 0.052, 0.047, 0.042, 0.036];
    const toeLengths = [0.205, 0.190, 0.174, 0.158, 0.142];
    for (let i = 0; i < toeOffsets.length; i++) {
      body = smoothUnion(body, ellipsoidDistance(
        x - (footX + side * toeOffsets[i]),
        y - (0.565 - i * 0.004),
        z + 3.555,
        toeRadii[i],
        toeLengths[i],
        0.050 - i * 0.002
      ), 0.014);
    }
  }

  return body;
}
