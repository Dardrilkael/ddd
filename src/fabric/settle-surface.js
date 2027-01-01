/**
 * The last step of the soft skin, after every layer (press, garment load,
 * momentum, gravity shape, volume) has written its positions. It works on the
 * result, so it covers any mix of them:
 *  - no edge may move its two ends apart by more than a share of its length,
 *    which removes tears, spikes and creases;
 *  - the normals are taken from the surface that is actually drawn.
 * restore() puts the layers' own values back before they write again, so the
 * correction never builds up from frame to frame.
 */
const MAX_STRAIN = 0.45; // relative movement of an edge's ends, per rest length
const PASSES = 8;
const MOVED = 2e-4;      // scene units

export function createSurfaceSettler({slots, rest, restNormal, edges}) {
  const count = rest.length / 3;
  const triangles = [];
  for (const slot of slots) {
    for (const i of slot.geometry.index.array) triangles.push(slot.base + i);
  }
  const pairs = Int32Array.from(edges);
  const room = new Float64Array(pairs.length / 2);
  for (let e = 0; e < room.length; e++) {
    const a = pairs[e * 2] * 3, b = pairs[e * 2 + 1] * 3;
    room[e] = MAX_STRAIN * Math.hypot(rest[a] - rest[b], rest[a + 1] - rest[b + 1], rest[a + 2] - rest[b + 2]);
  }
  const shift = new Float32Array(count * 3); // movement from rest
  const raw = new Float32Array(count * 3);   // positions as the layers left them
  const moved = new Uint8Array(count), changed = new Uint8Array(count);
  let touched = [];

  // Buffers are reused every frame.
  const sums = new Float64Array(count * 3), restSurface = new Float64Array(count * 3);
  const turned = new Uint8Array(count), wasTurned = new Uint8Array(count);
  const active = new Int32Array(room.length);

  /** Unit normal of every marked vertex of the surface at rest + offset, into out. */
  function surfaceNormals(offset, marked, out) {
    out.fill(0);
    for (let t = 0; t < triangles.length; t += 3) {
      const i = triangles[t], j = triangles[t + 1], k = triangles[t + 2];
      if (!(marked[i] | marked[j] | marked[k])) continue;
      const a = i * 3, b = j * 3, c = k * 3;
      const px = rest[a] + offset[a], py = rest[a + 1] + offset[a + 1], pz = rest[a + 2] + offset[a + 2];
      const ux = rest[b] + offset[b] - px, uy = rest[b + 1] + offset[b + 1] - py, uz = rest[b + 2] + offset[b + 2] - pz;
      const vx = rest[c] + offset[c] - px, vy = rest[c + 1] + offset[c + 1] - py, vz = rest[c + 2] + offset[c + 2] - pz;
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      out[a] += x; out[a + 1] += y; out[a + 2] += z;
      out[b] += x; out[b + 1] += y; out[b + 2] += z;
      out[c] += x; out[c + 1] += y; out[c + 2] += z;
    }
    for (let i = 0; i < count; i++) {
      if (!marked[i]) continue;
      const o = i * 3;
      const x = out[o], y = out[o + 1], z = out[o + 2], length = Math.sqrt(x * x + y * y + z * z) || 1;
      out[o] = x / length; out[o + 1] = y / length; out[o + 2] = z / length;
    }
  }
  surfaceNormals(shift, new Uint8Array(count).fill(1), restSurface);

  // An edge that was within its limit stays so until one of its ends moves, so
  // later passes only look again at edges whose ends have moved since.
  const movedAt = new Int32Array(count), seenAt = new Int32Array(room.length);

  function limit() {
    movedAt.fill(0); seenAt.fill(-1);
    let clock = 0;
    let used = 0;
    for (let e = 0; e < room.length; e++) if (moved[pairs[e * 2]] | moved[pairs[e * 2 + 1]]) active[used++] = e;
    for (let pass = 0; pass < PASSES; pass++) {
      let over = false;
      for (let n = 0; n < used; n++) {
        const e = active[n], a = pairs[e * 2], b = pairs[e * 2 + 1];
        if (movedAt[a] <= seenAt[e] && movedAt[b] <= seenAt[e]) continue;
        seenAt[e] = clock;
        const o = a * 3, q = b * 3;
        const x = shift[q] - shift[o], y = shift[q + 1] - shift[o + 1], z = shift[q + 2] - shift[o + 2];
        const squared = x * x + y * y + z * z;
        if (squared <= room[e] * room[e]) continue;
        const length = Math.sqrt(squared), share = (length - room[e]) / length / 2;
        shift[o] += x * share; shift[o + 1] += y * share; shift[o + 2] += z * share;
        shift[q] -= x * share; shift[q + 1] -= y * share; shift[q + 2] -= z * share;
        changed[a] = changed[b] = 1;
        movedAt[a] = movedAt[b] = ++clock;
        if (length - room[e] > MOVED) over = true;
      }
      if (!over) break;
    }
  }

  return {
    /** Undo the last correction of positions. */
    restore() {
      for (const {slot, local, i} of touched) {
        for (let k = 0; k < 3; k++) slot.position.array[local * 3 + k] = raw[i * 3 + k];
      }
    },
    /** Correct what the layers wrote; returns the slots that need an upload. */
    apply() {
      changed.fill(0);
      for (const slot of slots) {
        const out = slot.position.array;
        for (let local = 0; local < slot.count; local++) {
          const i = slot.base + local;
          for (let k = 0; k < 3; k++) {
            raw[i * 3 + k] = out[local * 3 + k];
            shift[i * 3 + k] = out[local * 3 + k] - rest[i * 3 + k];
          }
          moved[i] = Math.abs(shift[i * 3]) + Math.abs(shift[i * 3 + 1]) + Math.abs(shift[i * 3 + 2]) > MOVED ? 1 : 0;
        }
      }
      limit();
      // A vertex beside a moved one also turns.
      turned.fill(0);
      for (let n = 0; n < room.length; n++) {
        const a = pairs[n * 2], b = pairs[n * 2 + 1];
        if (moved[a] | moved[b] | changed[a] | changed[b]) turned[a] = turned[b] = 1;
      }
      surfaceNormals(shift, turned, sums);
      touched = [];
      for (const slot of slots) {
        const out = slot.position.array, normals = slot.normal.array;
        for (let local = 0; local < slot.count; local++) {
          const i = slot.base + local, o = i * 3;
          if (changed[i]) {
            for (let k = 0; k < 3; k++) out[local * 3 + k] = rest[o + k] + shift[o + k];
            touched.push({slot, local, i});
          }
          if (turned[i]) {
            const x = restNormal[o] + sums[o] - restSurface[o];
            const y = restNormal[o + 1] + sums[o + 1] - restSurface[o + 1];
            const z = restNormal[o + 2] + sums[o + 2] - restSurface[o + 2];
            const length = Math.sqrt(x * x + y * y + z * z) || 1;
            normals[local * 3] = x / length; normals[local * 3 + 1] = y / length; normals[local * 3 + 2] = z / length;
          } else if (wasTurned[i]) {
            for (let k = 0; k < 3; k++) normals[local * 3 + k] = restNormal[o + k];
          }
        }
        slot.position.needsUpdate = slot.normal.needsUpdate = true;
      }
      wasTurned.set(turned);
    },
    reset() { touched = []; wasTurned.fill(0); }
  };
}
