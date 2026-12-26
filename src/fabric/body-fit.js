/**
 * Garment fitting against the measured mannequin geometry. The skirt and hosiery
 * defaults were sized for the procedural mannequin, which has a different shape.
 */
const TAU = Math.PI * 2;
const ANGLES = 128;
const SLICES = 100;

/**
 * Radial outline of the body around the studio Z axis. Each slice also carries
 * the widest radius above it, because hanging cloth cannot tuck back in.
 */
export function createBodyOutline(geometries, {top = 0.16, bottom = -1.3} = {}) {
  const radii = new Float32Array(SLICES * ANGLES);
  const step = (top - bottom) / (SLICES - 1);
  const splat = (x, y, z) => {
    const slice = Math.round((top - z) / step);
    if (slice < 0 || slice >= SLICES) return;
    const angle = Math.floor(((Math.atan2(y, x) / TAU + 1) % 1) * ANGLES) % ANGLES;
    const index = slice * ANGLES + angle;
    radii[index] = Math.max(radii[index], Math.hypot(x, y));
  };

  // Sample triangle interiors so that coarse triangles leave no empty bins.
  for (const geometry of geometries) {
    const p = geometry.getAttribute('position').array;
    const indices = geometry.index.array;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      if (Math.min(p[a + 2], p[b + 2], p[c + 2]) > top
          || Math.max(p[a + 2], p[b + 2], p[c + 2]) < bottom) continue;
      for (let j = 0; j <= 4; j++) {
        for (let k = 0; j + k <= 4; k++) {
          const u = j / 4, v = k / 4, w = 1 - u - v;
          splat(p[a] * w + p[b] * u + p[c] * v,
            p[a + 1] * w + p[b + 1] * u + p[c + 1] * v,
            p[a + 2] * w + p[b + 2] * u + p[c + 2] * v);
        }
      }
    }
  }

  const hanging = radii.slice();
  for (let slice = 1; slice < SLICES; slice++) {
    for (let angle = 0; angle < ANGLES; angle++) {
      const index = slice * ANGLES + angle;
      hanging[index] = Math.max(hanging[index], hanging[index - ANGLES]);
    }
  }

  function radiusAt(x, y, z) {
    const s = Math.min(SLICES - 1, Math.max(0, (top - z) / step));
    const a = ((Math.atan2(y, x) / TAU + 1) % 1) * ANGLES - 0.5;
    const s0 = Math.floor(s), s1 = Math.min(SLICES - 1, s0 + 1);
    const a0 = (Math.floor(a) + ANGLES) % ANGLES, a1 = (a0 + 1) % ANGLES;
    const fa = a - Math.floor(a), fs = s - s0;
    const row = r => hanging[r * ANGLES + a0] * (1 - fa) + hanging[r * ANGLES + a1] * fa;
    return row(s0) * (1 - fs) + row(s1) * fs;
  }

  return {radiusAt};
}

/** Wrap a skirt sampler so it hugs the waist and drapes outside the hips. */
export function fitSkirtSampler(sample, outline, clearance = 0.028) {
  return (u, v, target) => {
    const point = sample(u, v, target);
    const radius = Math.hypot(point.x, point.y);
    const body = outline.radiusAt(point.x, point.y, point.z) + clearance;
    const t = Math.min(1, Math.max(0, v));
    const release = Math.min(1, t / 0.5);
    const flare = body + (radius - body) * release * release * (3 - 2 * release);
    const fitted = t === 0 ? body : Math.max(flare, body + 0.05 * t);
    const scale = fitted / radius;
    point.x *= scale;
    point.y *= scale;
    return point;
  };
}
