/**
 * A mesh saved as it will be drawn, so it loads without being generated again.
 *
 *   "MSH1" | uint32 header length | JSON header | raw typed arrays
 *
 * Every array starts on a 4-byte boundary. Numbers are little endian.
 */
const TYPES = {Float32Array, Uint32Array, Uint16Array, Uint8Array};
const MAGIC = 0x3148534d; // "MSH1"
const aligned = n => Math.ceil(n / 4) * 4;

export function encodeMesh(geometry, extra = {}) {
  const parts = Object.entries(geometry.attributes).map(([name, a]) => ({name, itemSize: a.itemSize, array: a.array}));
  if (geometry.index) parts.push({name: 'index', itemSize: 1, array: geometry.index.array});
  let offset = 0;
  const arrays = parts.map(({name, itemSize, array}) => {
    const entry = {name, itemSize, type: array.constructor.name, length: array.length, offset};
    offset += aligned(array.byteLength);
    return entry;
  });
  const json = new TextEncoder().encode(JSON.stringify(
    {...extra, name: geometry.name, userData: geometry.userData, arrays}));
  const start = aligned(8 + json.length);
  const out = new Uint8Array(start + offset);
  const view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  parts.forEach(({array}, i) => {
    out.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), start + arrays[i].offset);
  });
  return out;
}

export function decodeMesh(Three, buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) throw new Error('Not a mesh file.');
  const length = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  const start = aligned(8 + length);
  const geometry = new Three.BufferGeometry();
  for (const {name, itemSize, type, length: count, offset} of header.arrays) {
    const array = new TYPES[type](buffer, start + offset, count);
    const attribute = new Three.BufferAttribute(array, itemSize);
    if (name === 'index') geometry.setIndex(attribute);
    else geometry.setAttribute(name, attribute);
  }
  geometry.name = header.name;
  geometry.userData = header.userData;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return {geometry, header};
}
