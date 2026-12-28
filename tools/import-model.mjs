#!/usr/bin/env node
/** Usage: node tools/import-model.mjs model.glb my-id   (output stays in /models, not in Git) */
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {validateModel} from '../src/fabric/models.js';

const [input, id] = process.argv.slice(2);
if (!input || !/^[a-z0-9-]+$/.test(id ?? '') || id === 'female-base') {
  throw new Error('Usage: node tools/import-model.mjs model.glb my-id (lowercase, digits, hyphens)');
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = path.join(root, 'models');
fs.mkdirSync(folder, {recursive: true});
fs.writeFileSync(path.join(folder, 'package.json'), '{"type":"module"}\n');
const output = path.join(folder, id + '.js');
execFileSync(process.execPath, [path.join(root, 'tools/measure-reference.mjs'), input, output], {stdio: 'inherit'});

const entry = {id, label: id, source: path.basename(input), license: 'unknown: local use only'};
validateModel({...entry, data: 'local', upper: await import(pathToFileURL(output))});
const list = path.join(folder, 'index.json');
const others = fs.existsSync(list) ? JSON.parse(fs.readFileSync(list)).filter(m => m.id !== id) : [];
fs.writeFileSync(list, JSON.stringify([...others, entry], null, 2));
console.log('Imported. Run npm start and choose "' + id + '" under Body model.');
