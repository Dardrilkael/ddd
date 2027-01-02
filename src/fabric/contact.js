/**
 * Contact on the posed surface, after bones, muscles and soft tissue have had
 * their say: soft parts flatten against the floor and against each other
 * instead of passing through. Studio axes: Z up. Works on welded vertices and
 * keeps all its buffers between frames.
 */
const REACH = 0.3;       // deepest overlap between body parts that is still found
const REST_APART = 0.45; // closer than this at rest is one piece of skin, not a contact
const SIDEWAYS = 0.18;   // how far a contact patch may sit off the opposite point
const PASSES = 2;        // detect and resolve rounds
const SAMPLE = 0.09;     // one vertex per cell of this size stands for its neighbours
const MARGIN = 0.04;     // a sample this close to touching still hands out its plane
const MAX_PUSH = 0.1;    // per round
const CROSSED = [0.12, 0.25]; // overlaps this deep fade out: pushing them apart only crumples
const SPREAD = 8;        // neighbour passes that soften a contact and its edge
const FLOOR_BULGE = 0.5; // share of the squashed depth that moves out sideways
const FLOOR_BAND = 0.16; // height above the floor that takes the sideways bulge
const CREASE_BULGE = 0.3; // the same for flesh squeezed in a joint
const JOINT_REACH = 1.8; // how far from a joint its two sides can meet
const JOINT_WIDTH = 0.55; // and how far to either side of it
const GAP = 0.002;       // surfaces never quite coincide

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const unit = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };

/**
 * `segment[i]` is the limb a vertex moves with, or -1 to leave it out of
 * contact. Parts of one limb are never tested against each other. `jointed`
 * lists segment pairs that meet at a joint: those are handled by `hinges`.
 */
export function createContact({rest, adjacency, segment, jointed = [], shares = null}) {
  const count = segment.length;
  const pressed = new Uint8Array(count);
  const push = new Float32Array(count * 3), spread = new Float32Array(count * 3);
  const next = new Float32Array(count * 3), hit = new Uint8Array(count);
  const depth = new Float32Array(count), soft = new Float32Array(count), softNext = new Float32Array(count);
  // Contacts are found between samples and resolved on every vertex.
  const sampleOf = new Int32Array(count).fill(-1), keys = new Map(), chosen = [];
  for (let i = 0; i < count; i++) {
    if (segment[i] < 0) continue;
    const key = [segment[i], ...[0, 1, 2].map(k => Math.floor(rest[i * 3 + k] / SAMPLE))].join();
    if (!keys.has(key)) { keys.set(key, chosen.length); chosen.push(i); }
    sampleOf[i] = keys.get(key);
  }
  const samples = Int32Array.from(chosen);
  const planes = new Float32Array(samples.length * 6), planar = new Uint8Array(samples.length);
  const cellOf = new Int32Array(count), items = new Int32Array(samples.length);
  let start = new Int32Array(1);
  const segments = 1 + segment.reduce((a, b) => Math.max(a, b), 0);
  // How much of each vertex moves with each segment; all of it unless told.
  const share = shares ?? Float32Array.from({length: count * segments}, (_, k) =>
    segment[k / segments | 0] === k % segments ? 1 : 0);
  const boxes = new Float32Array(segments * 6);
  const skip = new Uint8Array(segments * segments);
  for (const [a, b] of jointed) skip[a * segments + b] = skip[b * segments + a] = 1;
  const near = new Uint8Array(count);

  /** Grid over the posed vertices that lie near another limb's bounding box. */
  function candidates(p) {
    boxes.fill(Infinity);
    for (let s = 0; s < segments; s++) boxes.fill(-Infinity, s * 6 + 3, s * 6 + 6);
    for (let i = 0; i < count; i++) {
      const s = segment[i];
      if (s < 0) continue;
      for (let k = 0; k < 3; k++) {
        const v = p[i * 3 + k];
        if (v < boxes[s * 6 + k]) boxes[s * 6 + k] = v;
        if (v > boxes[s * 6 + 3 + k]) boxes[s * 6 + 3 + k] = v;
      }
    }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let found = 0;
    near.fill(0);
    for (const i of samples) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      for (let s = 0; s < segments; s++) {
        const b = s * 6;
        if (s === segment[i] || skip[s * segments + segment[i]] || x < boxes[b] - REACH || x > boxes[b + 3] + REACH
          || y < boxes[b + 1] - REACH || y > boxes[b + 4] + REACH
          || z < boxes[b + 2] - REACH || z > boxes[b + 5] + REACH) continue;
        near[i] = 1; found++;
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], p[i * 3 + k]); max[k] = Math.max(max[k], p[i * 3 + k]);
        }
        break;
      }
    }
    if (!found) return null;
    const size = min.map((v, k) => Math.floor((max[k] - v) / REACH) + 1);
    const cells = size[0] * size[1] * size[2];
    if (start.length < cells + 1) start = new Int32Array(cells + 1);
    start.fill(0, 0, cells + 1);
    for (const i of samples) {
      if (!near[i]) continue;
      cellOf[i] = Math.floor((p[i * 3] - min[0]) / REACH)
        + size[0] * (Math.floor((p[i * 3 + 1] - min[1]) / REACH)
        + size[1] * Math.floor((p[i * 3 + 2] - min[2]) / REACH));
      start[cellOf[i]]++;
    }
    for (let c = 1; c <= cells; c++) start[c] += start[c - 1];
    for (const i of samples) if (near[i]) items[--start[cellOf[i]]] = i;
    return {min, size};
  }

  /** Where two limbs cross, each side gives up half of the overlap. */
  function detect(p, normals, grid) {
    planar.fill(0);
    const {min, size} = grid;
    for (let n = 0; n < samples.length; n++) {
      const i = samples[n];
      if (!near[i]) continue;
      const a = i * 3;
      const cx = Math.floor((p[a] - min[0]) / REACH), cy = Math.floor((p[a + 1] - min[1]) / REACH);
      const cz = Math.floor((p[a + 2] - min[2]) / REACH);
      let best = REACH * REACH, bx = 0, by = 0, bz = 0, overlap = -Infinity, other = -1;
      for (let z = Math.max(0, cz - 1); z <= Math.min(size[2] - 1, cz + 1); z++) {
        for (let y = Math.max(0, cy - 1); y <= Math.min(size[1] - 1, cy + 1); y++) {
          for (let x = Math.max(0, cx - 1); x <= Math.min(size[0] - 1, cx + 1); x++) {
            const c = x + size[0] * (y + size[1] * z);
            for (let e = start[c]; e < start[c + 1]; e++) {
              const j = items[e];
              if (segment[j] === segment[i] || skip[segment[j] * segments + segment[i]]) continue;
              const b = j * 3;
              const dx = p[a] - p[b], dy = p[a + 1] - p[b + 1], dz = p[a + 2] - p[b + 2];
              const d = dx * dx + dy * dy + dz * dz;
              if (d >= best) continue;
              // Facing surfaces only.
              if (normals[a] * normals[b] + normals[a + 1] * normals[b + 1]
                + normals[a + 2] * normals[b + 2] > -0.2) continue;
              const rx = rest[a] - rest[b], ry = rest[a + 1] - rest[b + 1], rz = rest[a + 2] - rest[b + 2];
              if (rx * rx + ry * ry + rz * rz < REST_APART * REST_APART) continue;
              // The contact plane lies between the two surfaces.
              let mx = normals[b] - normals[a], my = normals[b + 1] - normals[a + 1];
              let mz = normals[b + 2] - normals[a + 2];
              const length = Math.hypot(mx, my, mz);
              mx /= length; my /= length; mz /= length;
              const along = dx * mx + dy * my + dz * mz;
              if (d - along * along > SIDEWAYS * SIDEWAYS) continue;
              best = d; bx = mx; by = my; bz = mz; overlap = GAP - along; other = b;
            }
          }
        }
      }
      if (overlap <= -MARGIN) continue;
      planes.set([(p[a] + p[other]) / 2, (p[a + 1] + p[other + 1]) / 2, (p[a + 2] + p[other + 2]) / 2,
        bx, by, bz], n * 6);
      planar[n] = 1;
    }
    for (let i = 0; i < count; i++) {
      const n = sampleOf[i];
      if (n < 0 || !planar[n]) continue;
      const a = i * 3, o = n * 6;
      const mx = planes[o + 3], my = planes[o + 4], mz = planes[o + 5];
      // The far side of a thin limb stays where it is.
      const facing = 1 - smooth(0, 0.5, normals[a] * mx + normals[a + 1] * my + normals[a + 2] * mz);
      if (!facing) continue;
      const out = GAP / 2 - ((p[a] - planes[o]) * mx + (p[a + 1] - planes[o + 1]) * my
        + (p[a + 2] - planes[o + 2]) * mz);
      if (out <= 0 || out > REACH) continue;
      const amount = facing * Math.min(out, MAX_PUSH) * (1 - smooth(...CROSSED, out));
      push[a] += mx * amount; push[a + 1] += my * amount; push[a + 2] += mz * amount;
      hit[i] = 1;
    }
  }

  /** Move contacts out, and let the surface around them follow part of the way. */
  function resolve(p) {
    spread.set(push);
    for (let pass = 0; pass < SPREAD; pass++) {
      next.set(spread);
      for (let i = 0; i < count; i++) {
        const around = adjacency[i];
        if (segment[i] < 0 || !around.length) continue;
        let x = 0, y = 0, z = 0;
        for (let n = 0; n < around.length; n++) {
          const j = around[n] * 3;
          x += spread[j]; y += spread[j + 1]; z += spread[j + 2];
        }
        const share = 0.9 / around.length;
        if (hit[i]) {
          // Contacts keep most of their own push and take the rest from around.
          const o = i * 3;
          next[o] = (push[o] + x / around.length) / 2;
          next[o + 1] = (push[o + 1] + y / around.length) / 2;
          next[o + 2] = (push[o + 2] + z / around.length) / 2;
          continue;
        }
        next[i * 3] = x * share; next[i * 3 + 1] = y * share; next[i * 3 + 2] = z * share;
      }
      spread.set(next);
    }
    for (let i = 0; i < count; i++) {
      const o = i * 3, x = spread[o], y = spread[o + 1], z = spread[o + 2];
      if (x * x + y * y + z * z < 1e-8) continue;
      p[o] += x; p[o + 1] += y; p[o + 2] += z;
      pressed[i] = 1;
    }
  }

  /**
   * The two sides of a bent joint meet on the plane halfway between them.
   * `pivot`, `near` and `far` are the posed joint and its two neighbours,
   * and `atRest` the same three points before posing.
   */
  function hingeContact(p, normals, {pivot, near: first, far, atRest, proximal, distal}) {
    const [jx, jy, jz] = atRest[0];
    const limbs = [atRest[1], atRest[2]].map(([x, y, z]) => unit(x - jx, y - jy, z - jz));
    const [px, py, pz] = pivot;
    const u = unit(first[0] - px, first[1] - py, first[2] - pz);
    const v = unit(far[0] - px, far[1] - py, far[2] - pz);
    // Nothing meets until the joint has closed well past 45 degrees.
    // Folded far past that, one plane no longer separates the two sides: let go.
    const cosine = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const closed = smooth(-0.7, -0.25, cosine) * (1 - smooth(0.6, 0.9, cosine));
    if (!closed) return;
    const m = unit(u[0] - v[0], u[1] - v[1], u[2] - v[2]); // towards the proximal side
    const inner = unit(u[0] + v[0], u[1] + v[1], u[2] + v[2]); // into the bend
    const axis = unit(m[1] * inner[2] - m[2] * inner[1], m[2] * inner[0] - m[0] * inner[2],
      m[0] * inner[1] - m[1] * inner[0]);
    const sides = [proximal, distal];
    for (let i = 0; i < count; i++) {
      if (segment[i] < 0) continue;
      const o = i * 3, x = p[o] - px, y = p[o + 1] - py, z = p[o + 2] - pz;
      const inside = x * inner[0] + y * inner[1] + z * inner[2];
      const across = x * axis[0] + y * axis[1] + z * axis[2];
      const far = Math.sqrt(x * x + y * y + z * z);
      if (inside <= 0 || Math.abs(across) >= JOINT_WIDTH || far >= JOINT_REACH) continue;
      // Signed distance past the halfway plane, positive on the proximal side.
      const d = x * m[0] + y * m[1] + z * m[2];
      let amount = 0;
      for (let k = 0; k < 2; k++) {
        const side = k ? -1 : 1, over = GAP / 2 - side * d;
        if (over <= 0) continue;
        let weight = 0;
        for (const s of sides[k]) weight += share[i * segments + s];
        if (!weight) continue;
        // Skin at the joint itself is shaped by the bones; contact starts further out.
        const [ax, ay, az] = limbs[k];
        const clear = smooth(0.1, 0.5, (rest[o] - jx) * ax + (rest[o + 1] - jy) * ay + (rest[o + 2] - jz) * az);
        amount += side * weight * clear * Math.min(over, REACH);
      }
      if (!amount) continue;
      // Fade out towards the back of the joint, the sides and the far end.
      amount *= closed * smooth(0, 0.25, inside) * (1 - smooth(0.25, JOINT_WIDTH, Math.abs(across)))
        * (1 - smooth(0.7 * JOINT_REACH, JOINT_REACH, far));
      const wide = CREASE_BULGE * Math.abs(amount)
        * (normals[o] * axis[0] + normals[o + 1] * axis[1] + normals[o + 2] * axis[2]);
      for (let k = 0; k < 3; k++) push[o + k] += amount * m[k] + wide * axis[k];
      hit[i] = 1;
    }
  }

  /** Flatten what is below the floor and let the squashed flesh widen. */
  function floorContact(p, normals, floor) {
    let any = false;
    for (let i = 0; i < count; i++) {
      depth[i] = segment[i] < 0 ? 0 : Math.max(0, floor - p[i * 3 + 2]);
      any ||= depth[i] > 0;
    }
    if (!any) return;
    soft.set(depth);
    for (let pass = 0; pass < SPREAD * 2; pass++) {
      for (let i = 0; i < count; i++) {
        const around = adjacency[i];
        let sum = soft[i];
        for (let n = 0; n < around.length; n++) sum += soft[around[n]];
        softNext[i] = sum / (around.length + 1);
      }
      soft.set(softNext);
    }
    for (let i = 0; i < count; i++) {
      if (segment[i] < 0) continue;
      const o = i * 3;
      const height = Math.max(0, p[o + 2] - floor);
      if (soft[i] > 1e-5 && height < FLOOR_BAND) {
        // Horizontal part of the normal: nothing under the middle, most at the rim.
        const out = FLOOR_BULGE * soft[i] * (1 - height / FLOOR_BAND);
        p[o] += normals[o] * out; p[o + 1] += normals[o + 1] * out;
        pressed[i] = 1;
      }
      if (depth[i] > 0) { p[o + 2] = floor; pressed[i] = 1; }
    }
  }

  return {
    /** 1 for every vertex the last apply() moved; their normals need refitting. */
    pressed,
    /** Correct posed `positions` in place. `normals` are unit posed normals. */
    apply(positions, normals, floor, hinges = []) {
      pressed.fill(0);
      for (let pass = 0; pass < PASSES; pass++) {
        push.fill(0); hit.fill(0);
        for (const hinge of hinges) hingeContact(positions, normals, hinge);
        const grid = candidates(positions);
        if (grid) detect(positions, normals, grid);
        if (!hit.some(Boolean)) break;
        resolve(positions);
      }
      floorContact(positions, normals, floor);
    }
  };
}
