/** Close-fitting garments ride on the posed skin: each point keeps its place beside the nearest skin points. */
// Skin is searched in small cells, outward from the point, up to REACH away.
const CELL = 0.04, RINGS = 6, LINKS = 4;

export function createFollowers({THREE, bodyGroup, garments, rest, allowed}) {
  if (!garments.length) return {show() {}, update() {}, ids: () => ({key: '', ids: []})};
  // Legwear toes and seat are child meshes; they need their own posed copies.
  const sources = garments.flatMap(garment => [garment, ...garment.children.filter(child => child.isMesh)]);
  // A hidden parent hides its source children, but not their copies.
  const shown = source => source.visible && (!garments.includes(source.parent) || source.parent.visible);
  const grid = new Map(), cells = [];
  const key = (x, y, z) => ((x + 512) * 1024 + y + 512) * 1024 + z + 512;
  const cell = v => Math.floor(v / CELL);
  rest.forEach((p, i) => {
    if (!allowed(i)) return;
    const k = key(cell(p.x), cell(p.y), cell(p.z));
    if (!grid.has(k)) {
      grid.set(k, []);
      cells.push([cell(p.x), cell(p.y), cell(p.z), grid.get(k)]);
    }
    grid.get(k).push(i);
  });
  const nearest = p => {
    const found = [];
    const cx = cell(p.x), cy = cell(p.y), cz = cell(p.z);
    const consider = list => {
      for (const i of list) {
        const d = p.distanceToSquared(rest[i]);
        let at = found.length;
        if (at === LINKS && d >= found[at - 1][1]) continue;
        while (at && found[at - 1][1] > d) at--;
        found.splice(at, 0, [i, d]);
        if (found.length > LINKS) found.pop();
      }
    };
    const visit = (x, y, z) => {
      const list = grid.get(key(cx + x, cy + y, cz + z));
      if (list) consider(list);
    };
    // One shell of cells at a time. Anything in a later shell is farther than
    // ring * CELL, so the search ends once all the links are nearer than that.
    for (let ring = 0; ring <= RINGS; ring++) {
      for (let x = -ring; x <= ring; x++) {
        for (let y = -ring; y <= ring; y++) {
          if (Math.abs(x) === ring || Math.abs(y) === ring) {
            for (let z = -ring; z <= ring; z++) visit(x, y, z);
          } else {
            visit(x, y, -ring);
            if (ring) visit(x, y, ring);
          }
        }
      }
      if (found.length === LINKS && found[LINKS - 1][1] <= (ring * CELL) ** 2) return found;
    }
    // Far from the skin, shells are mostly empty: go through the occupied cells
    // instead, skipping those that cannot hold anything nearer.
    found.length = 0;
    const gap = (v, c) => Math.max(0, c * CELL - v, v - (c + 1) * CELL);
    for (const [x, y, z, list] of cells) {
      if (found.length === LINKS
        && gap(p.x, x) ** 2 + gap(p.y, y) ** 2 + gap(p.z, z) ** 2 >= found[LINKS - 1][1]) continue;
      consider(list);
    }
    return found;
  };

  const items = sources.map(source => {
    const position = source.geometry.getAttribute('position');
    const ids = new Uint32Array(position.count * LINKS), weights = new Float32Array(position.count * LINKS);
    const p = new THREE.Vector3();
    for (let v = 0; v < position.count; v++) {
      const links = nearest(p.fromBufferAttribute(position, v));
      const raw = links.map(([, d]) => 1 / (d + 1e-5));
      const total = raw.reduce((a, b) => a + b, 0);
      links.forEach(([i], k) => { ids[v * LINKS + k] = i; weights[v * LINKS + k] = raw[k] / total; });
    }
    const geometry = source.geometry.clone();
    const mesh = new THREE.Mesh(geometry, source.material);
    mesh.name = source.name + ' (posed)';
    mesh.renderOrder = source.renderOrder;
    mesh.frustumCulled = false;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.visible = false;
    bodyGroup.add(mesh);
    return {source, mesh, geometry, ids, weights};
  });

  const q = new THREE.Quaternion(), v = new THREE.Vector3(), n = new THREE.Vector3();
  return {
    meshes: items.map(item => item.mesh),
    // The source keeps its own visibility switch; while posed it moves to a layer the camera skips.
    show(on) {
      for (const {source, mesh} of items) {
        source.layers.set(on ? 1 : 0);
        mesh.visible = on && shown(source);
      }
    },
    /** Body vertices the visible garments follow; key changes with visibility. */
    ids() {
      const used = items.filter(({source}) => shown(source));
      const key = used.map(({source}) => source.id).join();
      return {key, get ids() { return used.flatMap(item => [...new Set(item.ids)]); }};
    },
    update(skin, rotation) {
      for (const {source, mesh, geometry, ids, weights} of items) {
        mesh.visible = shown(source);
        if (!mesh.visible) continue;
        const from = source.geometry.getAttribute('position').array;
        const normals = source.geometry.getAttribute('normal').array;
        const out = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
        for (let i = 0; i < out.count; i++) {
          let x = 0, y = 0, z = 0;
          for (let k = i * LINKS; k < i * LINKS + LINKS; k++) {
            const w = weights[k];
            if (!w) continue;
            const s = ids[k], r = rest[s];
            const px = from[i * 3] - r.x, py = from[i * 3 + 1] - r.y, pz = from[i * 3 + 2] - r.z;
            const qx = rotation[s * 4], qy = rotation[s * 4 + 1], qz = rotation[s * 4 + 2], qw = rotation[s * 4 + 3];
            const tx = 2 * (qy * pz - qz * py), ty = 2 * (qz * px - qx * pz), tz = 2 * (qx * py - qy * px);
            x += w * (skin[s * 3] + px + qw * tx + qy * tz - qz * ty);
            y += w * (skin[s * 3 + 1] + py + qw * ty + qz * tx - qx * tz);
            z += w * (skin[s * 3 + 2] + pz + qw * tz + qx * ty - qy * tx);
          }
          out.array[i * 3] = x; out.array[i * 3 + 1] = y; out.array[i * 3 + 2] = z;
          n.fromArray(normals, i * 3).applyQuaternion(q.fromArray(rotation, ids[i * LINKS] * 4));
          normal.array[i * 3] = n.x; normal.array[i * 3 + 1] = n.y; normal.array[i * 3 + 2] = n.z;
        }
        out.needsUpdate = normal.needsUpdate = true;
        geometry.boundingSphere = null;
      }
    }
  };
}
