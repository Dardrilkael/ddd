/**
 * Closed surface zones. Each one is a patch grown along the surface from a seed,
 * with a pinned border and its own volume response. Momentum lives in body-dynamics.
 *   height: fraction of stature   side: scene units left/right   face: 1 front, -1 back
 *   radius: along the surface     volume: bulge share
 */
export const ZONES = {
  abdomen: {height: 0.6, side: 0, face: 1, radius: 0.6, volume: 0.9},
  chestL: {height: 0.72, side: -0.35, face: 1, radius: 0.4, volume: 0.8},
  chestR: {height: 0.72, side: 0.35, face: 1, radius: 0.4, volume: 0.8},
  seatL: {height: 0.49, side: -0.35, face: -1, radius: 0.5, volume: 0.8},
  seatR: {height: 0.49, side: 0.35, face: -1, radius: 0.5, volume: 0.8},
  thighL: {height: 0.38, side: -0.4, face: 1, radius: 0.55, volume: 0.6},
  thighR: {height: 0.38, side: 0.4, face: 1, radius: 0.55, volume: 0.6},
  calfL: {height: 0.2, side: -0.35, face: -1, radius: 0.4, volume: 0.4},
  calfR: {height: 0.2, side: 0.35, face: -1, radius: 0.4, volume: 0.4}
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
    return {name, ...spec, seed, members: [], bulge: 0};
  });
  zones.forEach((zone, id) => {
    if (zone.seed < 0) return;
    geodesic([zone.seed], zone.radius, (i, d) => {
      const t = 1 - d / zone.radius, w = t * t * (3 - 2 * t);
      if (!excluded?.[i] && w > weight[i]) { weight[i] = w; zoneOf[i] = id; }
    });
  });
  for (let i = 0; i < count; i++) if (zoneOf[i] >= 0) zones[zoneOf[i]].members.push(i);

  return {
    get active() { return zones.some(zone => zone.bulge > 1e-5); },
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
    /** True once a bulge differs visibly from the one last noted by shown(). */
    get changed() {
      return zones.some(({bulge, drawn = 0}) => Math.abs(bulge - drawn) > 1e-4 || (bulge === 0) !== (drawn === 0));
    },
    shown() { for (const zone of zones) zone.drawn = zone.bulge; },
    offset(i, out) {
      const zone = zones[zoneOf[i]];
      if (!zone) return;
      const w = weight[i];
      for (let a = 0; a < 3; a++) out[a] += w * zone.bulge * restNormal[i * 3 + a];
    },
    reset() {
      for (const zone of zones) zone.bulge = zone.drawn = 0;
    },
    at: i => zones[zoneOf[i]]?.name ?? null,
    get sizes() { return Object.fromEntries(zones.map(zone => [zone.name, zone.members.length])); }
  };
}
