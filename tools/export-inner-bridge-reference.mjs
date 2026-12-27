#!/usr/bin/env node
// Export the exact runtime inner-bridge mesh in the averaged STL's axis order.
// This does not alter the source mesh or write into the body-data asset.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as THREE from 'three';
import {createParametricBody} from '../src/fabric/parametric-body.js';

const REFERENCE_CM = 0.04824121; // project scene units per STL centimetre
const DEFAULT_MIDLINE_Y_CM = 0.98;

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
  buffer.write('ddd-inner-bridge-reference-export', 0, 'ascii');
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

const bodyDataPath = path.resolve(argument('body-data', 'body-surface-data.json'));
const outputDirectory = path.resolve(argument('out-dir', 'render-output/inner-bridge-reference'));
const midlineY = Number(argument('midline-y', DEFAULT_MIDLINE_Y_CM));
if (!Number.isFinite(midlineY)) throw new Error('--midline-y must be a finite STL-centimetre value.');
if (!fs.existsSync(bodyDataPath)) {
  throw new Error('Body data not found: ' + bodyDataPath);
}
const bodyData = JSON.parse(fs.readFileSync(bodyDataPath, 'utf8'));
const config = bodyData?.data?.config ?? bodyData?.config;
if (!config?.navelHeight || !config?.profile) {
  throw new Error('Body data is missing config.navelHeight or config.profile.');
}

fs.mkdirSync(outputDirectory, {recursive: true});
const bodyGroup = new THREE.Group();
const material = new THREE.MeshStandardMaterial();
const body = createParametricBody({THREE, bodyGroup, material, bodyData});
const geometry = body.bridgeMesh.geometry;
const position = geometry.getAttribute('position');
const sourceIndices = geometry.index?.array;
if (!position || !sourceIndices?.length) {
  body.dispose();
  throw new Error('Generated inner-bridge geometry has no indexed position data.');
}

// The runtime bridge has already passed through sourceToStudio:
//   app X = source lateral X
//   app Y = source depth Z
//   app Z = source height Y - 4
// The averaged STL uses X=height, Y=lateral, Z=depth.
// Navel height is the vertical anchor; depth has deliberately no translation
// here so a later point-to-surface fit can solve the depth origin separately.
const vertexCount = position.count;
const mapped = new Float32Array(vertexCount * 3);
const source = new Float32Array(vertexCount * 3);
for (let i = 0; i < vertexCount; i++) {
  const x = position.getX(i);
  const y = position.getY(i);
  const z = position.getZ(i);
  source.set([x, y, z], i * 3);
  mapped[i * 3] = (z + 4 - config.navelHeight) / REFERENCE_CM;
  mapped[i * 3 + 1] = x / REFERENCE_CM + midlineY;
  mapped[i * 3 + 2] = y / REFERENCE_CM;
}

const stlPath = path.join(outputDirectory, 'inner-bridge-current-model-reference-frame.stl');
const csvPath = path.join(outputDirectory, 'inner-bridge-current-model-points.csv');
const reportPath = path.join(outputDirectory, 'inner-bridge-current-model-export.json');
const triangleCount = writeBinaryStl(stlPath, mapped, sourceIndices);

const diagnosticNames = [
  'surfaceOffset', 'centralBlendOffset', 'localizedFeatureOffset', 'cleftOffset',
  'vulvarFoldOffset', 'outerLabiaOffset', 'innerLabiaOffset', 'interlabialSulcusOffset'
];
const diagnostics = Object.fromEntries(diagnosticNames.map(name => [name, geometry.getAttribute(name)]));
const csvHeader = [
  'vertex', 'row', 'column',
  'stl_height_X_cm', 'stl_lateral_Y_cm', 'stl_depth_Z_local_cm',
  'source_lateral_scene', 'source_depth_scene', 'source_height_scene'
].concat(diagnosticNames);
const csvRows = [csvHeader.join(',')];
const columns = Number(geometry.userData?.surfaceRefinement?.transverseSegments ?? 256) + 1;
for (let i = 0; i < vertexCount; i++) {
  const values = [
    i, Math.floor(i / columns), i % columns,
    mapped[i * 3], mapped[i * 3 + 1], mapped[i * 3 + 2],
    source[i * 3], source[i * 3 + 1], source[i * 3 + 2]
  ];
  for (const name of diagnosticNames) values.push(diagnostics[name]?.getX(i) ?? '');
  csvRows.push(values.join(','));
}
fs.writeFileSync(csvPath, csvRows.join('\n') + '\n');

const bounds = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
for (let i = 0; i < vertexCount; i++) {
  for (let axis = 0; axis < 3; axis++) {
    bounds[0][axis] = Math.min(bounds[0][axis], mapped[i * 3 + axis]);
    bounds[1][axis] = Math.max(bounds[1][axis], mapped[i * 3 + axis]);
  }
}
const report = {
  bodyData: bodyDataPath,
  bodySchema: bodyData.schema,
  sourceGeometry: 'createParametricBody().bridgeMesh.geometry after production sourceToStudio and seam correction',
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
  vertices: vertexCount,
  triangles: triangleCount,
  boundsStlCm: bounds,
  diagnosticAttributes: diagnosticNames.filter(name => diagnostics[name]),
  files: {
    stl: path.basename(stlPath),
    csv: path.basename(csvPath)
  }
};
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
material.dispose();
body.dispose();
console.log(JSON.stringify({stlPath, csvPath, reportPath, vertices: vertexCount, triangles: triangleCount, boundsStlCm: bounds}, null, 2));
