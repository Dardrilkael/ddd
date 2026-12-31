#!/usr/bin/env node
// Export the production lower-body surfaces in the averaged STL axis order.
// Includes both leg/pelvic shells and the inner-thigh bridge. The source mesh
// and local body-data asset are never modified.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as THREE from 'three';
import {createParametricBody} from '../src/fabric/parametric-body.js';

const REFERENCE_CM = 0.04824121; // project scene units per STL centimetre
const DEFAULT_MIDLINE_Y_CM = 0.98;
const DIAGNOSTIC_NAMES = [
  'surfaceOffset', 'centralBlendOffset', 'localizedFeatureOffset', 'centerGrooveOffset',
  'anteriorSurfaceFoldOffset', 'outerMedialFoldOffset', 'innerMedialFoldOffset', 'medialGrooveOffset',
  'frontCenterCarryOffset', 'rearPelvicOffset'
];

function argument(name, fallback) {
  const prefix = '--' + name + '=';
  const found = process.argv.find(value => value.startsWith(prefix));
  if (found) return found.slice(prefix.length);
  const index = process.argv.indexOf('--' + name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

function writeBinaryStl(filePath, positions, indices) {
  const triangleCount = Math.floor(indices.length / 3);
  const buffer = Buffer.alloc(84 + triangleCount * 50);
  buffer.write('ddd-lower-body-pelvic-reference-export', 0, 'ascii');
  buffer.writeUInt32LE(triangleCount, 80);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 84;

  const read = (vertex, axis) => positions[vertex * 3 + axis];
  for (let face = 0; face < triangleCount; face++) {
    const ia = indices[face * 3];
    const ib = indices[face * 3 + 1];
    const ic = indices[face * 3 + 2];
    const ax = read(ia, 0), ay = read(ia, 1), az = read(ia, 2);
    const abx = read(ib, 0) - ax, aby = read(ib, 1) - ay, abz = read(ib, 2) - az;
    const acx = read(ic, 0) - ax, acy = read(ic, 1) - ay, acz = read(ic, 2) - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;
    for (const value of [nx, ny, nz,
      ax, ay, az,
      read(ib, 0), read(ib, 1), read(ib, 2),
      read(ic, 0), read(ic, 1), read(ic, 2)]) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  fs.writeFileSync(filePath, buffer);
  return triangleCount;
}

function toReferenceAxes(position, navelHeight, midlineY, output) {
  for (let i = 0; i < position.count; i++) {
    const appX = position.getX(i);
    const appY = position.getY(i);
    const appZ = position.getZ(i);
    output[i * 3] = (appZ + 4 - navelHeight) / REFERENCE_CM;
    output[i * 3 + 1] = appX / REFERENCE_CM + midlineY;
    output[i * 3 + 2] = appY / REFERENCE_CM;
  }
}

const bodyDataPath = path.resolve(argument('body-data', 'body-surface-data.json'));
const outputDirectory = path.resolve(argument('out-dir', 'render-output/inner-bridge-reference'));
const midlineY = Number(argument('midline-y', DEFAULT_MIDLINE_Y_CM));
if (!Number.isFinite(midlineY)) throw new Error('--midline-y must be a finite STL-centimetre value.');
if (!fs.existsSync(bodyDataPath)) throw new Error('Body data not found: ' + bodyDataPath);

const bodyData = JSON.parse(fs.readFileSync(bodyDataPath, 'utf8'));
const config = bodyData?.data?.config ?? bodyData?.config;
if (!config?.navelHeight || !config?.profile) {
  throw new Error('Body data is missing config.navelHeight or config.profile.');
}

fs.mkdirSync(outputDirectory, {recursive: true});
const bodyGroup = new THREE.Group();
const material = new THREE.MeshStandardMaterial();
let body;
try {
  body = createParametricBody({THREE, bodyGroup, material, bodyData});

  const parts = [
    // The lower rows of this shell are the anterior pelvis. It must be
    // included: the medial contour cannot be calibrated against the bridge
    // alone because the bridge only spans the inner-thigh attachment gap.
    {name: 'torso-pelvic-shell', mesh: body.bodyMesh},
    {name: 'left-pelvic-leg', mesh: body.legMeshes[0]},
    {name: 'right-pelvic-leg', mesh: body.legMeshes[1]},
    {name: 'inner-bridge', mesh: body.bridgeMesh}
  ];
  const totalVertices = parts.reduce(
    (sum, part) => sum + part.mesh.geometry.getAttribute('position').count, 0);
  const mapped = new Float32Array(totalVertices * 3);
  const combinedIndices = [];
  const csvRows = [[
    'mesh_part', 'mesh_vertex', 'row', 'column',
    'stl_height_X_cm', 'stl_lateral_Y_cm', 'stl_depth_Z_local_cm',
    'source_lateral_scene', 'source_depth_scene', 'source_height_scene',
    ...DIAGNOSTIC_NAMES
  ].join(',')];

  let vertexBase = 0;
  const partSummaries = [];
  for (const part of parts) {
    const geometry = part.mesh.geometry;
    const position = geometry.getAttribute('position');
    const index = geometry.index?.array;
    if (!position || !index?.length) {
      throw new Error('Missing indexed position data for ' + part.name);
    }

    const localMapped = new Float32Array(position.count * 3);
    toReferenceAxes(position, config.navelHeight, midlineY, localMapped);
    mapped.set(localMapped, vertexBase * 3);

    const drawRange = geometry.drawRange ?? {start: 0, count: index.length};
    const start = Math.max(0, Math.floor(drawRange.start ?? 0));
    const available = Math.max(0, index.length - start);
    const requested = Number.isFinite(drawRange.count) ? drawRange.count : available;
    const end = Math.min(index.length, start + Math.max(0, Math.floor(requested)));
    for (let at = start; at + 2 < end; at += 3) {
      combinedIndices.push(
        vertexBase + index[at],
        vertexBase + index[at + 1],
        vertexBase + index[at + 2]
      );
    }

    const diagnostics = Object.fromEntries(DIAGNOSTIC_NAMES.map(name => [
      name, geometry.getAttribute(name)
    ]));
    const columns = part.name === 'inner-bridge'
      ? Number(geometry.userData?.surfaceRefinement?.transverseSegments ?? 256) + 1
      : Number(geometry.userData?.bodySurface?.angularSegments ?? 128) + 1;
    for (let vertex = 0; vertex < position.count; vertex++) {
      const values = [
        part.name, vertex, Math.floor(vertex / columns), vertex % columns,
        localMapped[vertex * 3], localMapped[vertex * 3 + 1], localMapped[vertex * 3 + 2],
        position.getX(vertex), position.getY(vertex), position.getZ(vertex)
      ];
      for (const name of DIAGNOSTIC_NAMES) values.push(diagnostics[name]?.getX(vertex) ?? '');
      csvRows.push(values.join(','));
    }

    partSummaries.push({
      name: part.name,
      vertices: position.count,
      triangles: Math.floor((end - start) / 3),
      drawRange: {start, count: end - start}
    });
    vertexBase += position.count;
  }

  const stlPath = path.join(outputDirectory, 'lower-body-pelvic-current-model-reference-frame.stl');
  const csvPath = path.join(outputDirectory, 'inner-bridge-current-model-points.csv');
  const reportPath = path.join(outputDirectory, 'inner-bridge-current-model-export.json');
  const triangleCount = writeBinaryStl(stlPath, mapped, combinedIndices);
  fs.writeFileSync(csvPath, csvRows.join('\n') + '\n');

  const bounds = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let i = 0; i < totalVertices; i++) {
    for (let axis = 0; axis < 3; axis++) {
      bounds[0][axis] = Math.min(bounds[0][axis], mapped[i * 3 + axis]);
      bounds[1][axis] = Math.max(bounds[1][axis], mapped[i * 3 + axis]);
    }
  }
  const report = {
    bodyData: bodyDataPath,
    bodySchema: bodyData.schema,
    sourceGeometry: 'production createParametricBody() anterior torso/pelvic shell, both leg shells and inner bridge',
    branchCoordinateConvention: 'app X=lateral, app Y=depth, app Z=height',
    referenceStlCoordinateConvention: 'STL X=height, Y=lateral, Z=depth',
    transform: {
      referenceCmSceneUnits: REFERENCE_CM,
      stlMidlineYcm: midlineY,
      navelHeightSceneUnits: config.navelHeight,
      stlX: '(appZ + 4 - config.navelHeight) / REFERENCE_CM',
      stlY: 'appX / REFERENCE_CM + midlineY',
      stlZLocal: 'appY / REFERENCE_CM; depth translation intentionally omitted'
    },
    vertices: totalVertices,
    triangles: triangleCount,
    boundsStlCm: bounds,
    parts: partSummaries,
    diagnosticAttributes: DIAGNOSTIC_NAMES,
    files: {
      stl: path.basename(stlPath),
      csv: path.basename(csvPath)
    }
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({
    stlPath, csvPath, reportPath,
    vertices: totalVertices, triangles: triangleCount,
    parts: partSummaries, boundsStlCm: bounds
  }, null, 2));
} finally {
  material.dispose();
  body?.dispose();
}
