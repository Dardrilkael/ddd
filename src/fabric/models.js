/**
 * Body models. Each file uses the body-surface-data-v1 schema; paths are
 * relative to this folder. Add an entry to offer another body.
 */
export const MODELS = [
  {id: 'default', label: 'Default', data: '../../body-surface-data.json'}
  // {id: 'tall', label: 'Tall', data: '../../models/tall.json'}
];

export function selectedModel(search) {
  const id = new URLSearchParams(search).get('model');
  return MODELS.find(model => model.id === id) ?? MODELS[0];
}
