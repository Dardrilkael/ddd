// UV layout for one painted skin image. Each body part is its own island:
// torso, legs and arms are unrolled around their axis (front in the middle,
// seam at the back); hands and feet are flat views of their two sides.
export const SIZE = 2048;
export const PARTS = 15;
const SCALE = 300; // pixels per scene unit
const NAMES = ['Torso', 'Left leg', 'Right leg', 'Left arm', 'Right arm',
  'L palm', 'L hand back', 'R palm', 'R hand back', 'L foot top', 'L sole', 'R foot top', 'R sole', 'L shin', 'R shin'];

function partOf(object, vertex, side) {
  const name = object.name;
  if (name.includes('hand')) return -1;
  if (name.includes('foot')) return -2;
  if (name.startsWith('Body') && name.includes('skin')) return side < 0 ? 1 : 2;
  const info = object.geometry.userData.bodySurface;
  if (info?.armStart && vertex >= info.armStart) return side < 0 ? 3 : 4;
  return 0;
}

/** Adds a per-triangle skinPart attribute and returns how each island is projected. */
export function buildAtlas(Three, meshes) {
  const points = Array.from({length: PARTS}, () => []);
  for (const mesh of meshes) {
    const geometry = mesh.geometry, rest = geometry.getAttribute('restPosition');
    const index = geometry.index, part = new Float32Array(rest.count);
    const count = index ? index.count : rest.count;
    const corner = (i) => index ? index.getX(i) : i;
    for (let i = 0; i < count; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => new Three.Vector3().fromBufferAttribute(rest, corner(i + k)));
      const last = corner(i + 2); // the vertex whose flat value the shader uses
      const side = Math.sign(a.x + b.x + c.x);
      let id = partOf(mesh, last, side);
      if (id < 0) {
        const n = b.clone().sub(a).cross(c.clone().sub(a));
        if (id === -1) id = (side < 0 ? 5 : 7) + (-n.x * side > 0 ? 0 : 1);
        else id = (side < 0 ? 9 : 11) + (n.z > -Math.abs(n.y) ? 0 : 1);
      }
      if ((id === 1 || id === 2) && (a.z + b.z + c.z) / 3 < -2.38) id += 12;
      part[last] = id;
      points[id].push(a, b, c);
    }
    geometry.setAttribute('skinPart', new Three.BufferAttribute(part, 1));
  }

  const islands = points.map((list, id) => {
    const axis = new Three.Vector3(0, 0, 1), centre = new Three.Vector3();
    const front = new Three.Vector3(0, 1, 0);
    list.forEach(p => centre.add(p));
    centre.divideScalar(list.length || 1);
    if ((id >= 1 && id <= 4) || id >= 13) {
      // Limb axis: from the middle of its lowest tenth to that of its highest.
      const sorted = [...list].sort((p, q) => p.z - q.z), n = Math.ceil(sorted.length / 10);
      const mean = (part) => part.reduce((s, p) => s.add(p), new Three.Vector3()).divideScalar(part.length);
      const low = mean(sorted.slice(0, n)), high = mean(sorted.slice(-n));
      axis.copy(high).sub(low).normalize();
      centre.copy(low).add(high).multiplyScalar(0.5);
      front.addScaledVector(axis, -front.dot(axis)).normalize();
    }
    if (id >= 9 && id < 13) { axis.set(0, 1, 0); front.set(0, 0, 1); }
    const side = axis.clone().cross(front).normalize();
    // Flat islands are mirrored for their second side, as seen from that side.
    if (id >= 5 && id < 13) {
      if (id < 9) side.set(0, (id === 5 || id === 8) ? 1 : -1, 0);
      else side.set(id % 2 ? -1 : 1, 0, 0);
    }
    const flat = id >= 5 && id < 13;
    let uMin = 0, uMax = 0, tMin = Infinity, tMax = -Infinity;
    for (const p of list) {
      const d = p.clone().sub(centre), t = d.dot(axis), u = d.dot(side);
      tMin = Math.min(tMin, t); tMax = Math.max(tMax, t);
      uMin = Math.min(uMin, u); uMax = Math.max(uMax, u);
    }
    // Unrolled islands are as wide as the part's mean circumference.
    let radius = 0;
    for (const p of list) {
      const d = p.clone().sub(centre);
      radius += d.addScaledVector(axis, -d.dot(axis)).length() / list.length;
    }
    const width = flat ? uMax - uMin : 2 * Math.PI * radius;
    return {centre, axis, side, front, flat, uMin: flat ? uMin : 0, width: width || 1,
      tMin, height: (tMax - tMin) || 1};
  });

  // Shelf packing in rows, shrunk until everything fits the square.
  let scale = SCALE, rects;
  for (;; scale *= 0.97) {
    let x = 16, y = 16, row = 0;
    rects = islands.map(island => {
      const w = island.width * scale, h = island.height * scale;
      if (x + w > SIZE - 16) { x = 16; y += row + 40; row = 0; }
      const rect = [x, y, w, h];
      x += w + 24; row = Math.max(row, h);
      return rect;
    });
    if (y + row < SIZE - 16) break;
  }
  return islands.map((island, i) => ({...island, rect: rects[i], name: NAMES[i]}));
}

/** Image position of a body point on an island: u and v run 0..1 within it. */
export function project(island, p) {
  const d = p.clone().sub(island.centre);
  const u = island.flat ? (d.dot(island.side) - island.uMin) / island.width
    : Math.atan2(d.dot(island.side), d.dot(island.front)) / (2 * Math.PI) + 0.5;
  return [u, (d.dot(island.axis) - island.tMin) / island.height];
}

export function drawTemplate(Three, meshes, islands) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const paint = canvas.getContext('2d');
  paint.fillStyle = '#a97c66';
  paint.fillRect(0, 0, SIZE, SIZE);
  paint.font = '24px sans-serif';
  islands.forEach((island, id) => {
    const [x, y, w, h] = island.rect;
    paint.save();
    paint.beginPath(); paint.rect(x, y, w, h); paint.clip();
    paint.fillStyle = paint.strokeStyle = '#c89478';
    paint.lineWidth = 3; paint.lineJoin = 'round';
    for (const mesh of meshes) {
      const geometry = mesh.geometry, rest = geometry.getAttribute('restPosition');
      const part = geometry.getAttribute('skinPart'), index = geometry.index;
      const count = index ? index.count : rest.count;
      for (let i = 0; i < count; i += 3) {
        const corners = [0, 1, 2].map(k => index ? index.getX(i + k) : i + k);
        if (part.getX(corners[2]) !== id) continue;
        const uv = corners.map(v => project(island, new Three.Vector3().fromBufferAttribute(rest, v)));
        const us = uv.map(q => q[0]);
        const wraps = !island.flat && Math.max(...us) - Math.min(...us) > 0.5;
        if (wraps) uv.forEach(q => { if (q[0] < 0.5) q[0] += 1; });
        for (const shift of wraps ? [0, -1] : [0]) {
          paint.beginPath();
          uv.forEach(([u, v]) => paint.lineTo(x + (u + shift) * w, y + (1 - v) * h));
          paint.closePath(); paint.fill(); paint.stroke();
        }
      }
    }
    paint.restore();
    paint.fillStyle = '#ffffff';
    paint.fillText(island.name, x, y + h + 28);
  });
  return canvas;
}
