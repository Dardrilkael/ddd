import {HEAD} from './profiles.js';
import {createHair} from './hair.js';

/**
 * Rebuilds the head loft with openings for the eyes and mouth, and adds the
 * eyeballs and mouth interior. The head moves as one rigid piece, so these can
 * be its children and the openings can be reshaped in head space.
 * Feature sizes are fractions of stature; h is height above the neck ring.
 */
const EYE = {x: 0.0195, h: 0.064, width: 0.0088, upper: 0.0040, lower: 0.0028, reach: 0.008, radius: 0.0095};
const MOUTH = {h: 0.029, width: 0.017, drop: 0.007};
const STEP = 0.001;

const clamp = v => Math.min(1, Math.max(0, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const bump = (v, width) => Math.exp(-((v / width) ** 2));

export function sculptFace(Three, head) {
  const source = head.geometry, H = source.userData.bodySurface.stature;
  const from = source.getAttribute('position').array;
  const heights = [0, ...HEAD.map(row => row[0])];
  const columns = (from.length / 3 - 1) / heights.length;

  // Round off the corners left by the sparse radial samples. The neck ring stays.
  const points = heights.map((_, r) => Array.from({length: columns}, (_, c) =>
    [0, 1, 2].map(k => from[(r * columns + c) * 3 + k])));
  for (let pass = 0; pass < 6; pass++) {
    for (let r = 1; r < points.length; r++) {
      const row = points[r];
      points[r] = row.map((p, c) => p.map((v, k) =>
        v / 2 + (row[(c + 1) % columns][k] + row[(c + columns - 1) % columns][k]) / 4));
    }
  }
  /** Catmull-Rom through one column's stations. */
  const sample = (c, h) => {
    let i = 0;
    while (i < heights.length - 2 && heights[i + 1] < h) i++;
    const t = clamp((h - heights[i]) / (heights[i + 1] - heights[i]));
    return [0, 1, 2].map(k => {
      const [a, b, d, e] = [i - 1, i, i + 1, i + 2].map(j => points[Math.max(0, Math.min(heights.length - 1, j))][c][k]);
      return b + 0.5 * t * (d - a + t * (2 * a - 5 * b + 4 * d - e + t * (3 * (b - d) + e - a)));
    });
  };

  // Rows are evenly spaced, with the eye and mouth lines doubled so they can part.
  const top = heights.at(-1);
  const rows = [{h: 0, side: 0}];
  for (let i = 4; i <= Math.round(top / STEP); i++) {
    const h = i * STEP;
    const slit = Math.abs(h - MOUTH.h) < STEP / 2 ? 'mouth' : Math.abs(h - EYE.h) < STEP / 2 ? 'eye' : null;
    if (slit) rows.push({h, side: -1, slit}, {h, side: 1, slit});
    else rows.push({h, side: 0});
  }

  for (let k = 1; k <= 5; k++) rows.push({h: top, side: 0, dome: k / 6});
  const peak = from.slice(-3);

  const front = Array.from({length: columns}, (_, c) => Math.cos(-Math.PI + 2 * Math.PI * c / columns) > 0.3);
  const lateral = (c, h) => sample(c, h)[0] / H;
  const eyeU = Array.from({length: columns}, (_, c) => (Math.abs(lateral(c, EYE.h)) - EYE.x) / EYE.width);
  const mouthU = Array.from({length: columns}, (_, c) => lateral(c, MOUTH.h) / MOUTH.width);
  const inEye = c => front[c] && Math.abs(eyeU[c]) < 1;
  const inMouth = c => front[c] && Math.abs(mouthU[c]) < 1;

  // The eyeballs sit just behind the surface at each eye.
  const R = EYE.radius * H;
  const eyes = [-1, 1].map(sign => {
    let best = 0, error = Infinity;
    for (let c = 0; c < columns; c++) {
      const d = Math.abs(lateral(c, EYE.h) - sign * EYE.x);
      if (front[c] && d < error) { error = d; best = c; }
    }
    const p = sample(best, EYE.h);
    return {sign, centre: new Three.Vector3(p[0], p[1] - R - 0.0008 * H, p[2])};
  });

  function vertex(row, c, open, blink) {
    let h = row.h;
    const side = row.side || Math.sign(row.h - EYE.h);
    if (inEye(c)) {
      const near = clamp(1 - Math.abs(row.h - EYE.h) / EYE.reach);
      const arch = 1 - eyeU[c] ** 2;
      h += (side > 0 ? EYE.upper * (1 - blink) : -EYE.lower * (1 - blink)) * arch * near;
    }
    const p = sample(c, h);
    if (row.dome) {
      const inward = 1 - row.dome, up = row.dome * (2 - row.dome);
      return [peak[0] + (p[0] - peak[0]) * inward, peak[1] + (p[1] - peak[1]) * inward, p[2] + (peak[2] - p[2]) * up];
    }
    if (!front[c]) return p;
    // A finer nose: a defined bridge and tip, drawn in at the sides.
    const x = p[0] / H;
    const bridge = smooth(0.043, 0.05, h) * (1 - smooth(0.06, 0.072, h));
    p[1] += H * (0.0019 * bump(x, 0.0042) * bridge + 0.0022 * bump(x, 0.0048) * bump(h - 0.046, 0.0043)
      - 0.0019 * bump(Math.abs(x) - 0.0112, 0.0042) * bump(h - 0.048, 0.0085));
    // Lips.
    const across = clamp(1 - (p[0] / H / (MOUTH.width * 1.08)) ** 2);
    const below = row.slit === 'mouth' ? row.side < 0 : row.h < MOUTH.h;
    p[1] += H * across * (below ? 0.0028 * bump(h - 0.0256, 0.0027) : 0.0022 * bump(h - 0.0318, 0.0022));
    // Wrap the lids over the eyeball.
    for (const eye of eyes) {
      const dx = p[0] - eye.centre.x, dz = p[2] - eye.centre.z;
      const weight = bump(Math.hypot(dx / 1.25, dz) / H, 0.0085) * smooth(0, R * 0.4, R * 1.35 - Math.hypot(dx, dz));
      const lid = eye.centre.y + Math.sqrt(Math.max(R * R * 0.16, R * R - dx * dx - dz * dz)) + 0.0011 * H;
      p[1] += (lid - p[1]) * clamp(weight * 1.6);
    }
    // The jaw drops everything under the lip line, fading out into the neck.
    if (below && open) {
      const chin = clamp(1 - (p[0] / H / 0.03) ** 2);
      const lip = Math.sqrt(clamp(1 - (p[0] / H / MOUTH.width) ** 2));
      const blend = smooth(0.018, MOUTH.h, row.h);
      p[2] -= open * MOUTH.drop * H * (chin * (1 - blend) + lip * blend) * smooth(0.004, 0.018, row.h);
    }
    return p;
  }

  // Doubled rows share vertices everywhere except across their own opening.
  const ids = [], owners = [];
  rows.forEach((row, r) => {
    ids.push(Array.from({length: columns}, (_, c) => {
      const parts = row.slit === 'eye' ? inEye(c) : row.slit === 'mouth' && inMouth(c);
      if (row.side === 1 && !parts) return ids[r - 1][c];
      owners.push([row, c]);
      return owners.length - 1;
    }));
  });
  const indices = [];
  for (let r = 0; r + 1 < rows.length; r++) {
    if (rows[r].side === -1) continue; // the opening itself
    for (let c = 0; c < columns; c++) {
      const d = (c + 1) % columns;
      indices.push(ids[r][c], ids[r + 1][d], ids[r][d], ids[r][c], ids[r + 1][c], ids[r + 1][d]);
    }
  }
  const crown = owners.length;
  const last = ids.at(-1);
  for (let c = 0; c < columns; c++) indices.push(crown, last[(c + 1) % columns], last[c]);

  const geometry = new Three.BufferGeometry();
  const position = new Three.Float32BufferAttribute(new Float32Array((owners.length + 1) * 3), 3);
  position.array.set(peak, crown * 3);
  geometry.setAttribute('position', position);
  geometry.setIndex(indices);
  geometry.name = source.name;
  geometry.userData = source.userData;

  // Rim of the mouth: the lower lip left to right, then the upper lip back again.
  const lipRow = rows.findIndex(row => row.slit === 'mouth');
  const span = Array.from({length: columns}, (_, c) => c).filter(inMouth);
  const rim = [...span.map(c => ids[lipRow][c]), ...span.map(c => ids[lipRow + 1][c]).reverse()];
  const n = rim.length, half = span.length;

  const inside = new Three.Mesh(new Three.BufferGeometry(),
    new Three.MeshStandardMaterial({color: 0x3a0f10, roughness: 0.85, side: Three.DoubleSide}));
  inside.name = 'Mouth interior';
  inside.geometry.setAttribute('position', new Three.Float32BufferAttribute(new Float32Array((n * 2 + 1) * 3), 3));
  inside.geometry.setIndex(rim.flatMap((_, i) => {
    const j = (i + 1) % n;
    return [i, j, n + j, i, n + j, n + i, n + i, n + j, n * 2];
  }));
  const teethMaterial = new Three.MeshStandardMaterial({color: 0xe8e0d0, roughness: 0.35, side: Three.DoubleSide});
  const teeth = [1, -1].map(jaw => {
    const mesh = new Three.Mesh(new Three.BufferGeometry(), teethMaterial);
    mesh.name = jaw > 0 ? 'Upper teeth' : 'Lower teeth';
    mesh.geometry.setAttribute('position', new Three.Float32BufferAttribute(new Float32Array(half * 6), 3));
    mesh.geometry.setIndex(Array.from({length: half - 1}, (_, i) =>
      [i * 2, i * 2 + 1, i * 2 + 3, i * 2, i * 2 + 3, i * 2 + 2]).flat());
    return mesh;
  });

  const eyeGeometry = new Three.SphereGeometry(R, 96, 64);
  // The sphere's pole is on +y, which is forward, so the iris is drawn around it.
  const colour = new Float32Array(eyeGeometry.getAttribute('position').count * 3);
  const shade = new Three.Color();
  for (let i = 0; i < colour.length / 3; i++) {
    const at = eyeGeometry.getAttribute('position');
    const angle = Math.acos(Math.max(-1, Math.min(1, at.getY(i) / R)));
    const around = Math.atan2(at.getZ(i), at.getX(i));
    // Hazel iris: fibres, a warm heart round the pupil and a dark outer ring.
    const fibre = 0.5 + 0.3 * Math.sin(around * 37) + 0.2 * Math.sin(around * 61 + angle * 40);
    shade.set(0xd8cdc6);
    if (angle < 0.52) {
      shade.set(0x5f4a26).lerp(new Three.Color(0x9a6a2c), smooth(0.34, 0.2, angle));
      shade.multiplyScalar(0.75 + 0.5 * fibre);
      shade.lerp(new Three.Color(0x1c120b), smooth(0.41, 0.5, angle));
      shade.lerp(new Three.Color(0x050302), smooth(0.2, 0.165, angle));
    } else {
      shade.lerp(new Three.Color(0xb98f86), smooth(0.8, 1.5, angle));
    }
    shade.toArray(colour, i * 3);
  }
  eyeGeometry.setAttribute('color', new Three.BufferAttribute(colour, 3));
  const eyeMaterial = new Three.MeshPhysicalMaterial(
    {vertexColors: true, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08});
  const balls = eyes.map(({sign, centre}) => {
    const ball = new Three.Mesh(eyeGeometry, eyeMaterial);
    ball.name = (sign < 0 ? 'Left' : 'Right') + ' eyeball';
    ball.position.copy(centre);
    return ball;
  });

  // A small bright point on each eye, which stays put as the gaze moves.
  const glintGeometry = new Three.SphereGeometry(R * 0.065, 10, 8);
  const glintMaterial = new Three.MeshBasicMaterial({color: 0xffffff});
  const glints = eyes.map(({centre}) => {
    const glint = new Three.Mesh(glintGeometry, glintMaterial);
    glint.name = 'Eye catchlight';
    glint.position.copy(centre).add(new Three.Vector3(-0.22 * R, 1.02 * R, 0.24 * R));
    return glint;
  });

  // Lashes grow from the lid edges, so they are rebuilt whenever the lids move.
  const LASHES = 46, JOINTS = 5;
  const lids = eyes.map(({sign}) => [1, -1].map(side => {
    const r = rows.findIndex(row => row.slit === 'eye' && row.side === side);
    return Array.from({length: columns}, (_, c) => c)
      .filter(c => inEye(c) && Math.sign(lateral(c, EYE.h)) === sign)
      .sort((a, b) => lateral(a, EYE.h) - lateral(b, EYE.h)).map(c => [r, c]);
  }));
  const lashGeometry = new Three.BufferGeometry();
  lashGeometry.setAttribute('position',
    new Three.Float32BufferAttribute(new Float32Array(4 * LASHES * JOINTS * 2 * 3), 3));
  lashGeometry.setIndex(Array.from({length: 4 * LASHES}, (_, n) => Array.from({length: JOINTS - 1}, (_, i) => {
    const k = (n * JOINTS + i) * 2;
    return [k, k + 1, k + 2, k + 1, k + 3, k + 2];
  })).flat(2));
  const lashes = new Three.Mesh(lashGeometry,
    new Three.MeshStandardMaterial({color: 0x140b07, roughness: 0.6, side: Three.DoubleSide}));
  lashes.name = 'Eyelashes';

  function growLashes(position, ids) {
    const out = lashGeometry.getAttribute('position');
    let v = 0;
    lids.forEach((pair, e) => pair.forEach((lid, lower) => {
      const edge = lid.map(([r, c]) => new Three.Vector3().fromBufferAttribute(position, ids[r][c]));
      for (let n = 0; n < LASHES; n++) {
        const t = (n + 0.5) / LASHES, x = t * (edge.length - 1), i = Math.min(edge.length - 2, Math.floor(x));
        const root = edge[i].clone().lerp(edge[i + 1], x - i);
        const sign = eyes[e].sign, outer = sign > 0 ? t : 1 - t;
        const length = H * (lower ? 0.0013 : 0.0026 + 0.0015 * outer) * Math.sin(Math.PI * (0.1 + 0.8 * t))
          * (0.85 + 0.3 * ((n * 7) % 5) / 4);
        // Upper lashes curl up and fall with the lid; lower ones curl down.
        const rise = lower ? -0.5 : 0.35 - 1.1 * state.blink;
        const curl = lower ? -0.4 : 0.9 * (1 - state.blink);
        for (let j = 0; j < JOINTS; j++) {
          const s = j / (JOINTS - 1), w = 0.0022 * (1 - 0.8 * s) * (lower ? 0.7 : 1);
          const px = root.x + sign * (outer - 0.4) * length * s;
          const py = root.y + 0.002 + length * 0.75 * s;
          const pz = root.z + length * (rise * s + curl * s * s);
          out.setXYZ(v++, px - w, py, pz);
          out.setXYZ(v++, px + w, py, pz);
        }
      }
    }));
    out.needsUpdate = true;
    lashGeometry.computeVertexNormals();
    lashGeometry.computeBoundingSphere();
  }

  const state = {yaw: 0, pitch: 0, blink: 0, open: 0};
  let shaped = '', neck = null;
  function update() {
    const key = state.open + ':' + state.blink;
    for (const glint of glints) glint.visible = state.blink < 0.35;
    // Gaze is in degrees; positive looks to the head's +x and upward.
    for (const ball of balls) ball.rotation.set(state.pitch * Math.PI / 180, 0, -state.yaw * Math.PI / 180);
    if (key === shaped) return;
    shaped = key;
    owners.forEach(([row, c], i) => position.array.set(vertex(row, c, state.open, state.blink), i * 3));
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    const normal = geometry.getAttribute('normal');
    if (neck) normal.array.set(neck);
    geometry.computeBoundingSphere();
    growLashes(position, ids);

    const at = inside.geometry.getAttribute('position');
    const back = [0, 0, 0];
    rim.forEach((v, i) => {
      const [x, y, z] = [position.getX(v), position.getY(v), position.getZ(v)];
      at.setXYZ(i, x, y, z);
      const deep = [x * 0.9, y - 0.011 * H, z + (i < half ? -1 : 1) * 0.003 * H];
      at.setXYZ(n + i, ...deep);
      deep.forEach((value, k) => { back[k] += value / n; });
    });
    at.setXYZ(n * 2, back[0], back[1] - 0.004 * H, back[2]);
    at.needsUpdate = true;
    inside.geometry.computeVertexNormals();
    teeth.forEach((mesh, t) => {
      const p = mesh.geometry.getAttribute('position'), jaw = t ? -1 : 1;
      for (let i = 0; i < half; i++) {
        const v = t ? rim[i] : rim[n - 1 - i];
        const x = position.getX(v) * 0.92, y = position.getY(v) - 0.0035 * H, z = position.getZ(v);
        p.setXYZ(i * 2, x, y, z + jaw * 0.0022 * H);
        p.setXYZ(i * 2 + 1, x, y, z - jaw * 0.0009 * H * Math.sqrt(clamp(1 - mouthU[span[i]] ** 2)));
      }
      p.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
    });
  }

  update();
  head.geometry = geometry;
  source.dispose();
  head.add(...balls, ...glints, lashes, inside, ...teeth);
  const hair = createHair(Three, head);

  return {
    hair,
    update(changes) {
      Object.assign(state, changes);
      update();
    },
    /** Keep the blended normals at the neck ring through later reshaping. */
    keepNeckNormals() {
      neck = geometry.getAttribute('normal').array.slice(0, columns * 3);
    },
    /** Lip colour, blush and eye shading, read by the skin shader. */
    addMakeup() {
      const makeup = new Float32Array(position.count * 3);
      owners.forEach(([row, c], i) => {
        if (!front[c]) return;
        const p = vertex(row, c, 0, 0), x = p[0] / H;
        // Lips: fuller below, with a dip at the middle of the upper edge.
        const u = x / (MOUTH.width * 0.98), dy = row.h - MOUTH.h;
        const taper = Math.sqrt(clamp(1 - u * u));
        const reach = (row.side < 0 || dy < 0 ? 0.0058 : 0.0048 - 0.0011 * bump(x, 0.0032)) * taper;
        const lip = reach > 0 ? 1 - smooth(0.75, 1.1, Math.abs(dy) / reach) : 0;
        const blush = bump(Math.abs(x) - 0.026, 0.009) * bump(row.h - 0.047, 0.009);
        const shade = bump(Math.abs(x) - EYE.x, 0.01) * bump(row.h - EYE.h - 0.005, 0.0035);
        makeup.set([lip, blush, shade], i * 3);
      });
      geometry.setAttribute('makeup', new Three.BufferAttribute(makeup, 3));
    }
  };
}
