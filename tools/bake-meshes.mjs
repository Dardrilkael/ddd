// Writes the meshes that never change into assets/. Run after editing their generators.
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {encodeMesh} from '../src/core/mesh-format.js';
import {createSdfHandGeometry} from '../src/fabric/upper-body/sdf-hand.js';

const path = relative => fileURLToPath(new URL('../' + relative, import.meta.url));

export function bakeHand() {
  const source = readFileSync(path('src/fabric/upper-body/sdf-hand.js'), 'utf8').replaceAll('\r\n', '\n');
  return encodeMesh(createSdfHandGeometry(), {source: createHash('sha256').update(source).digest('hex')});
}

export const HAND_FILE = path('assets/sdf-hand.mesh');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(path('assets'), {recursive: true});
  const bytes = bakeHand();
  writeFileSync(HAND_FILE, bytes);
  console.log(`Wrote assets/sdf-hand.mesh (${(bytes.length / 1024).toFixed(0)} KB)`);
}
