/**
 * Body models. A model is a body-surface-data-v1 file (torso, legs, feet; path
 * relative to this folder) plus upper-body tables shaped like profiles.js
 * (LANDMARKS, TRUNK, ARM, DIGIT, FINGERS, THUMB). Add an entry to offer
 * another body; nothing is borrowed from female-base for missing tables.
 */
import * as female from './upper-body/profiles.js';

export const MODELS = [
  {
    id: 'female-base', label: 'Female base', data: '../../body-surface-data.json', upper: female,
    source: 'Innerscene Corp female base mesh (upper-body tables); local body data file (lower body)',
    license: 'CC0-1.0 for the upper-body reference'
  }
];

export function selectedModel(search, models = MODELS) {
  const id = new URLSearchParams(search).get('model');
  return models.find(model => model.id === id) ?? models[0];
}

/** Throw on a definition the upper-body generator cannot use. */
export function validateModel(model) {
  const fail = what => { throw new Error('Model ' + model?.id + ': ' + what + '.'); };
  for (const key of ['id', 'label', 'data', 'source', 'license', 'upper']) if (!model?.[key]) fail('missing ' + key);
  const {LANDMARKS, TRUNK, ARM, DIGIT, FINGERS, THUMB} = model.upper;
  for (const name of Object.keys(female.LANDMARKS)) {
    if (!Number.isFinite(LANDMARKS?.[name])) fail('landmark ' + name + ' is unavailable');
  }
  for (const [name, table, width] of [['TRUNK', TRUNK, 15], ['ARM', ARM, 5], ['DIGIT', DIGIT, 2]]) {
    const ok = Array.isArray(table) && table.length > 1 && table.every((row, i) =>
      row.length === width && row.every(Number.isFinite) && (i === 0 || row[0] > table[i - 1][0]));
    if (!ok) fail('invalid table ' + name);
  }
  const digitOk = d => d?.length > 0 && d?.radius > 0;
  if (FINGERS?.length !== 4 || !FINGERS.every(digitOk) || !digitOk(THUMB)) fail('invalid finger data');
  return model;
}

/** Add models imported with tools/import-model.mjs (kept in the gitignored /models). */
export async function addLocalModels(fetchImpl = fetch) {
  const response = await fetchImpl(new URL('../../models/index.json', import.meta.url));
  if (!response.ok) return;
  for (const entry of await response.json()) {
    MODELS.push({...entry, data: '../../body-surface-data.json',
      upper: await import('../../models/' + entry.id + '.js')});
  }
}
