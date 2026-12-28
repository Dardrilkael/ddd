/**
 * Closed surface zones. Each one is a patch grown along the surface from a seed,
 * with a pinned border, its own mass-spring motion and its own volume response.
 *   height: fraction of stature   side: scene units left/right   face: 1 front, -1 back
 *   radius: along the surface     hz / damping: motion          volume: bulge share
 */
export const ZONES = {
  abdomen: {height: 0.6, side: 0, face: 1, radius: 0.6, hz: 3, damping: 0.22, volume: 0.9},
  chestL: {height: 0.72, side: -0.35, face: 1, radius: 0.4, hz: 3.4, damping: 0.25, volume: 0.8},
  chestR: {height: 0.72, side: 0.35, face: 1, radius: 0.4, hz: 3.4, damping: 0.25, volume: 0.8},
  seatL: {height: 0.49, side: -0.35, face: -1, radius: 0.5, hz: 3.6, damping: 0.25, volume: 0.8},
  seatR: {height: 0.49, side: 0.35, face: -1, radius: 0.5, hz: 3.6, damping: 0.25, volume: 0.8},
  thighL: {height: 0.38, side: -0.4, face: 1, radius: 0.55, hz: 4.5, damping: 0.35, volume: 0.6},
  thighR: {height: 0.38, side: 0.4, face: 1, radius: 0.55, hz: 4.5, damping: 0.35, volume: 0.6},
  calfL: {height: 0.2, side: -0.35, face: -1, radius: 0.4, hz: 6, damping: 0.45, volume: 0.4},
  calfR: {height: 0.2, side: 0.35, face: -1, radius: 0.4, hz: 6, damping: 0.45, volume: 0.4}
};

export function createBodyZones({rest, restNormal, displacement, count, geodesic, floorZ, stature, excluded}) {
  let low = Infinity, high = -Infinity;
  for (let i = 2; i < count * 3; i += 3) { low = Math.min(low, rest[i]); high = Math.max(high, rest[i]); }
  // Zone heights are fractions of the whole stature; a body without a head is
  // shorter than that, so prefer the stated floor and stature over the extent.
  if (stature) { low = floorZ; high = floorZ + stature; }
  const zoneOf = new Int8Array(count).fill(-1), weight = new Float32Array(count);
  const zones = Object.entries(ZONES).map(([name, spec]) => {
    const z = low + spec.height * (high - low);
    let seed = -1, best = -Infinity;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      if (excluded?.[i] || Math.abs(rest[o + 2] - z) > 0.08 || restNormal[o + 1] * spec.face < 0.5) continue;
      const score = spec.face * rest[o + 1] - 2 * Math.abs(rest[o] - spec.side);
      if (score > best) { best = score; seed = i; }
    }
    return {name, ...spec, seed, members: [], p: [0, 0, 0], v: [0, 0, 0], bulge: 0};
  });
  zones.forEach((zone, id) => {
    if (zone.seed < 0) return;
    geodesic([zone.seed], zone.radius, (i, d) => {
      const t = 1 - d / zone.radius, w = t * t * (3 - 2 * t);
      if (!excluded?.[i] && w > weight[i]) { weight[i] = w; zoneOf[i] = id; }
    });
  });
  for (let i = 0; i < count; i++) if (zoneOf[i] >= 0) zones[zoneOf[i]].members.push(i);

  let active = false;
  const kick = (zone, x, y, z) => { zone.v[0] += x; zone.v[1] += y; zone.v[2] += z; active = true; };
  return {
    get active() { return active; },
    step(dt) {
      if (!active) return;
      let energy = 0;
      for (const zone of zones) {
        const k = (2 * Math.PI * zone.hz) ** 2, c = 4 * Math.PI * zone.hz * zone.damping;
        for (let a = 0; a < 3; a++) {
          zone.v[a] += (-k * zone.p[a] - c * zone.v[a]) * dt;
          zone.p[a] += zone.v[a] * dt;
          energy = Math.max(energy, Math.abs(zone.p[a]), Math.abs(zone.v[a]) * 0.05);
        }
      }
      if (energy < 2e-4) this.reset();
    },
    /** What is pushed in at one place comes out elsewhere inside the same zone. */
    measure() {
      for (const zone of zones) {
        let pushed = 0, total = 0;
        for (const i of zone.members) {
          const o = i * 3;
          pushed -= (displacement[o] * restNormal[o] + displacement[o + 1] * restNormal[o + 1]
            + displacement[o + 2] * restNormal[o + 2]);
          total += weight[i];
        }
        zone.bulge = total ? Math.max(0, pushed / total) * zone.volume : 0;
      }
    },
    offset(i, out) {
      const zone = zones[zoneOf[i]];
      if (!zone) return;
      const w = weight[i];
      for (let a = 0; a < 3; a++) out[a] += w * (zone.p[a] + zone.bulge * restNormal[i * 3 + a]);
    },
    impulse(i, direction, speed) {
      const zone = zones[zoneOf[i]];
      if (zone) kick(zone, direction.x * speed * weight[i], direction.y * speed * weight[i], direction.z * speed * weight[i]);
    },
    bounce() { for (const zone of zones) kick(zone, 0, 0.1, 0.45); },
    reset() {
      for (const zone of zones) { zone.p.fill(0); zone.v.fill(0); zone.bulge = 0; }
      active = false;
    },
    at: i => zones[zoneOf[i]]?.name ?? null,
    get sizes() { return Object.fromEntries(zones.map(zone => [zone.name, zone.members.length])); }
  };
}
