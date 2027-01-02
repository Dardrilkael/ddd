/**
 * Hair and brows as thin ribbons, built once from the sculpted head and carried
 * by it. Sizes are fractions of stature; h is height above the neck ring.
 */
export const HAIR_STYLES = ['bun', 'bob', 'none'];
export const HAIR_COLOUR = '#3a2117';
// Hairline: [angle from the face, lowest height that grows hair].
const HAIRLINE = [[0, 0.108], [0.55, 0.103], [0.95, 0.09], [1.25, 0.073], [1.7, 0.076], [2.1, 0.052], [2.6, 0.034], [Math.PI, 0.03]];
const AZ = 72, EL = 48;

export function createHair(Three, head) {
  const {stature: H, neckBaseZ} = head.geometry.userData.bodySurface;
  const position = head.geometry.getAttribute('position');
  const points = Array.from({length: position.count}, (_, i) => new Three.Vector3().fromBufferAttribute(position, i));
  const top = Math.max(...points.map(p => p.z));
  const skull = points.filter(p => p.z > neckBaseZ + 0.06 * H);
  const ys = skull.map(p => p.y);
  const centre = new Three.Vector3(0, (Math.min(...ys) + Math.max(...ys)) / 2, neckBaseZ + 0.073 * H);

  // The head's radius in every direction from its centre.
  const radius = new Float32Array(AZ * EL);
  const cell = d => {
    const a = (Math.atan2(d.x, d.y) / (2 * Math.PI) + 1.5) % 1, e = Math.asin(d.z) / Math.PI + 0.5;
    return [a * AZ, e * (EL - 1)];
  };
  const d = new Three.Vector3();
  for (const p of points) {
    d.subVectors(p, centre);
    const r = d.length(), [a, e] = cell(d.normalize());
    const k = Math.round(e) * AZ + Math.round(a) % AZ;
    radius[k] = Math.max(radius[k], r);
  }
  for (let pass = 0; pass < 24; pass++) {
    const from = radius.slice();
    for (let e = 0; e < EL; e++) {
      for (let a = 0; a < AZ; a++) {
        const k = e * AZ + a;
        const around = [e * AZ + (a + 1) % AZ, e * AZ + (a + AZ - 1) % AZ,
          Math.min(EL - 1, e + 1) * AZ + a, Math.max(0, e - 1) * AZ + a].map(j => from[j]).filter(v => v > 0);
        if (!around.length) continue;
        const mean = around.reduce((s, v) => s + v, 0) / around.length;
        // Fill the gaps; after that only smooth outward, so skin never shows through.
        radius[k] = !from[k] ? mean : pass < 8 ? from[k] : Math.max(from[k], (from[k] + mean) / 2);
      }
    }
  }
  const surface = (dir, lift = 0) => {
    const [a, e] = cell(dir);
    const a0 = Math.floor(a) % AZ, e0 = Math.min(EL - 2, Math.floor(e)), u = a - Math.floor(a), v = e - e0;
    const at = (x, y) => radius[y * AZ + x % AZ];
    const r = (at(a0, e0) * (1 - u) + at(a0 + 1, e0) * u) * (1 - v)
      + (at(a0, e0 + 1) * (1 - u) + at(a0 + 1, e0 + 1) * u) * v;
    return dir.clone().multiplyScalar(r + lift).add(centre);
  };
  const direction = (angle, elevation) => new Three.Vector3(Math.sin(angle) * Math.cos(elevation),
    Math.cos(angle) * Math.cos(elevation), Math.sin(elevation));
  const hairline = angle => {
    const a = Math.abs(angle), i = Math.max(1, HAIRLINE.findIndex(row => row[0] >= a));
    const [[x0, y0], [x1, y1]] = [HAIRLINE[i - 1], HAIRLINE[i]];
    return neckBaseZ + (y0 + (y1 - y0) * (a - x0) / (x1 - x0)) * H;
  };
  const onScalp = dir => surface(dir).z > hairline(Math.atan2(dir.x, dir.y));

  // A fixed sequence, so the same head always grows the same hair.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  /** Collects ribbons into one geometry. */
  function ribbons() {
    const at = [], normals = [], colours = [], index = [];
    const side = new Three.Vector3(), along = new Three.Vector3(), face = new Three.Vector3();
    return {
      add(path, width, shade, normalOf) {
        const first = at.length / 3;
        path.forEach((p, i) => {
          along.subVectors(path[Math.min(i + 1, path.length - 1)], path[Math.max(0, i - 1)]).normalize();
          const n = normalOf(p);
          side.crossVectors(n, along).normalize();
          const t = i / (path.length - 1);
          const w = width * (1 - 0.85 * t * t) / 2;
          for (const s of [-1, 1]) {
            at.push(p.x + side.x * w * s, p.y + side.y * w * s, p.z + side.z * w * s);
            normals.push(n.x + side.x * s * 0.35, n.y + side.y * s * 0.35, n.z + side.z * s * 0.35);
            const c = shade * (0.85 + 0.3 * t);
            colours.push(c, c, c);
          }
          if (i) {
            const k = first + i * 2;
            // Wind each face towards its normal, so neither side shades inside out.
            face.crossVectors(side, along);
            if (face.dot(n) >= 0) index.push(k - 2, k - 1, k, k - 1, k + 1, k);
            else index.push(k - 2, k, k - 1, k - 1, k, k + 1);
          }
        });
      },
      geometry() {
        const geometry = new Three.BufferGeometry();
        geometry.setAttribute('position', new Three.Float32BufferAttribute(at, 3));
        geometry.setAttribute('normal', new Three.Float32BufferAttribute(normals, 3));
        geometry.setAttribute('color', new Three.Float32BufferAttribute(colours, 3));
        geometry.setIndex(index);
        return geometry;
      }
    };
  }
  const outward = p => p.clone().sub(centre).normalize();
  const shade = () => 0.6 + 0.8 * random() ** 2;

  /** A thin skin of hair colour under the strands, ending on the hairline. */
  function cap() {
    const at = [], index = [];
    const columns = 144, rows = 40;
    for (let a = 0; a <= columns; a++) {
      const angle = a / columns * 2 * Math.PI - Math.PI;
      // The lowest elevation at this angle that still grows hair.
      let low = -Math.PI / 2, high = Math.PI / 2;
      for (let i = 0; i < 24; i++) {
        const middle = (low + high) / 2;
        if (onScalp(direction(angle, middle))) high = middle; else low = middle;
      }
      for (let e = 0; e <= rows; e++) {
        // The edge stays a little inside the strands, which soften it.
        const elevation = high + 0.035 + (Math.PI / 2 - high - 0.035) * e / rows;
        at.push(...surface(direction(angle, elevation), e ? 0.008 : 0.002).toArray());
      }
    }
    for (let a = 0; a < columns; a++) {
      for (let e = 0; e < rows; e++) {
        const p = a * (rows + 1) + e, q = p + rows + 1;
        index.push(p, q + 1, q, p, p + 1, q + 1);
      }
    }
    const geometry = new Three.BufferGeometry();
    geometry.setAttribute('position', new Three.Float32BufferAttribute(at, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    geometry.setAttribute('color', new Three.Float32BufferAttribute(new Float32Array(at.length).fill(0.75), 3));
    return geometry;
  }

  /** Fine short hairs that break up the front edge. */
  function wisps(strands) {
    for (let n = 0; n < 700; n++) {
      const angle = (random() * 2 - 1) * 2.4;
      const z = hairline(angle) - 0.012 + random() * 0.05;
      let low = -Math.PI / 2, high = Math.PI / 2;
      for (let i = 0; i < 20; i++) {
        const middle = (low + high) / 2;
        if (surface(direction(angle, middle)).z > z) high = middle; else low = middle;
      }
      const drift = (random() - 0.5) * 0.12 - Math.sign(angle) * 0.05;
      const path = Array.from({length: 5}, (_, i) =>
        surface(direction(angle - drift * i / 4, high + 0.2 * i / 4), 0.006 + 0.002 * i));
      strands.add(path, 0.0045, shade(), outward);
    }
  }

  /** Roots spread evenly over the scalp. */
  function roots(count) {
    const out = [];
    while (out.length < count) {
      const dir = direction(random() * 2 * Math.PI - Math.PI, Math.asin(random() * 2 - 1));
      if (onScalp(dir)) out.push(dir);
    }
    return out;
  }

  /** Pulled back into a coiled low bun. */
  function bun() {
    const strands = ribbons();
    const back = direction(Math.PI, -0.12);
    wisps(strands);
    for (const root of roots(2300)) {
      const lift = 0.012 + random() * 0.022, wave = random() * 6.3;
      const turn = new Three.Quaternion().setFromUnitVectors(root, back);
      const path = Array.from({length: 16}, (_, i) => {
        const t = i / 15;
        const dir = root.clone().applyQuaternion(new Three.Quaternion().slerp(turn, t));
        return surface(dir, 0.006 + lift * Math.sin(Math.min(1, t * 2.5) * Math.PI / 2) + 0.004 * Math.sin(wave + t * 7));
      });
      strands.add(path, 0.017, shade(), outward);
    }
    const middle = surface(back, 0.085);
    const u = new Three.Vector3(1, 0, 0), v = new Three.Vector3().crossVectors(back, u).normalize();
    for (let n = 0; n < 500; n++) {
      // Arcs round the bun's axis, on a flattened ball.
      const tilt = random() * 1.5, from = random() * 6.3, sweep = 1.2 + random() * 2.5, size = 0.94 + random() * 0.1;
      const path = Array.from({length: 18}, (_, i) => {
        const a = from + sweep * i / 17, slope = tilt + 0.35 * Math.sin(a * 1.3 + from);
        return middle.clone()
          .addScaledVector(u, 0.17 * size * Math.sin(slope) * Math.cos(a))
          .addScaledVector(v, 0.15 * size * Math.sin(slope) * Math.sin(a))
          .addScaledVector(back, 0.11 * size * Math.cos(slope));
      });
      strands.add(path, 0.017, shade(), p => p.clone().sub(middle).normalize());
    }
    return strands.geometry();
  }

  /** Side parted, falling to the jaw. */
  function bob() {
    const strands = ribbons();
    const hem = neckBaseZ + 0.018 * H;
    for (const root of roots(3000)) {
      const start = surface(root);
      const angle = Math.atan2(root.x, root.y);
      const sideSign = start.x > -0.09 ? 1 : -1;
      // Hair from the front sweeps aside, clear of the face.
      const end = sideSign * Math.max(Math.abs(angle), 1.4 + random() * 0.25);
      const lift = 0.018 + random() * 0.05;
      const last = direction(end, -0.05);
      const turn = new Three.Quaternion().setFromUnitVectors(root, last);
      const path = Array.from({length: 14}, (_, i) => {
        const t = i / 13;
        const dir = root.clone().applyQuaternion(new Three.Quaternion().slerp(turn, t));
        return surface(dir, 0.006 + lift * Math.sin(t * Math.PI / 2));
      });
      const from = path.at(-1), length = from.z - hem + (random() - 0.5) * 0.04;
      for (let i = 1; i <= 10; i++) {
        const t = i / 10;
        const curl = 1 + 0.07 * Math.sin(t * Math.PI) - 0.2 * t ** 3;
        path.push(new Three.Vector3(from.x * curl, centre.y + (from.y - centre.y) * curl, from.z - length * t));
      }
      strands.add(path, 0.019, shade(), p => new Three.Vector3(p.x, p.y - centre.y, Math.max(0, p.z - centre.z)).normalize());
    }
    return strands.geometry();
  }

  /** Front surface depth at (x, z), from the nearest few head vertices. */
  function frontAt(x, z) {
    const near = points.filter(p => p.y > centre.y && Math.abs(p.x - x) < 0.06 && Math.abs(p.z - z) < 0.03);
    let sum = 0, total = 0;
    for (const p of near) {
      const w = 1 / ((p.x - x) ** 2 + (p.z - z) ** 2 + 2e-5);
      sum += p.y * w; total += w;
    }
    // Rest on the highest nearby point, so nothing sinks into a ridge.
    const close = near.filter(p => Math.hypot(p.x - x, p.z - z) < 0.02);
    return total ? Math.max(sum / total, ...close.map(p => p.y)) : centre.y;
  }

  function brows() {
    const strands = ribbons();
    for (const sign of [-1, 1]) {
      for (let n = 0; n < 240; n++) {
        const t = random();
        const x = sign * (0.0078 + 0.025 * t) * H;
        const arch = 0.0042 * Math.sin(Math.PI * Math.min(1, t * 0.72 + 0.04));
        const thick = 0.0036 * (1 - 0.6 * t) * (random() - 0.5);
        const z = neckBaseZ + (0.0728 + arch + thick) * H;
        const lean = 1 - t * 1.5; // upright at the nose, flat then falling at the tail
        const path = Array.from({length: 4}, (_, i) => {
          const px = x + sign * 0.017 * i, pz = z + 0.007 * i * lean;
          return new Three.Vector3(px, frontAt(px, pz) + 0.005, pz);
        });
        strands.add(path, 0.0036, 1.1 + 0.7 * random(), () => new Three.Vector3(sign * t * 0.5, 1, 0.1).normalize());
      }
    }
    return strands.geometry();
  }

  const material = new Three.MeshStandardMaterial(
    {color: HAIR_COLOUR, vertexColors: true, roughness: 0.46, side: Three.DoubleSide});
  const mesh = (name, geometry) => {
    const made = new Three.Mesh(geometry, material);
    made.name = name;
    made.castShadow = true;
    // Hair gives way, so it must not prop the body up off the floor.
    made.userData.noContact = true;
    return made;
  };
  const browMesh = mesh('Eyebrows', brows());
  const styles = {};
  let style = 'none';
  head.add(browMesh);

  /** Each style is built the first time it is worn. */
  function setStyle(next) {
    if (!HAIR_STYLES.includes(next)) throw new RangeError('Unknown hair style: ' + next);
    if (next !== 'none' && !styles[next]) {
      seed = 7;
      const group = new Three.Group();
      group.name = 'Hair · ' + next;
      group.add(mesh('Hair cap', cap()), mesh('Hair strands', next === 'bun' ? bun() : bob()));
      head.add(group);
      styles[next] = group;
    }
    style = next;
    for (const [name, group] of Object.entries(styles)) group.visible = name === next;
  }
  setStyle('bob');

  return {setStyle, get style() { return style; }, setColour: value => material.color.set(value)};
}
