/** Shared non-uniform cubic Hermite interpolation for anatomical profiles. */
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function sampleProfile(coordinate, profile, component) {
  return sampleProfileBy(coordinate, profile, row => row[component]);
}

export function sampleProfileBy(coordinate, profile, valueAt) {
  const first = profile[0][0], last = profile.at(-1)[0];
  const t = clamp(coordinate, first, last);
  let i = 0;
  while (i + 1 < profile.length - 1 && profile[i + 1][0] < t) i++;
  const a = profile[i], b = profile[i + 1];
  const span = b[0] - a[0];
  const u = clamp((t - a[0]) / span, 0, 1);
  const previous = profile[Math.max(0, i - 1)];
  const next = profile[Math.min(profile.length - 1, i + 2)];
  const y0 = valueAt(a), y1 = valueAt(b);
  const m0 = i === 0 ? (y1 - y0) / span
    : (y1 - valueAt(previous)) / (b[0] - previous[0]);
  const m1 = i + 2 >= profile.length ? (y1 - y0) / span
    : (valueAt(next) - y0) / (next[0] - a[0]);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * y0
    + (u3 - 2 * u2 + u) * span * m0
    + (-2 * u3 + 3 * u2) * y1
    + (u3 - u2) * span * m1;
}
