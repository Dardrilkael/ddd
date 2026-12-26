/** Cubic Hermite interpolation over [coordinate, ...values] tables with slope tables. */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Fritsch-Carlson slopes: C1 and free of overshoot between samples. */
export function slopeTable(table) {
  const slopes = table.map(row => row.map(() => 0));
  for (let c = 1; c < table[0].length; c++) {
    const h = [], d = [];
    for (let i = 0; i + 1 < table.length; i++) {
      h.push(table[i + 1][0] - table[i][0]);
      d.push((table[i + 1][c] - table[i][c]) / h[i]);
    }
    slopes[0][c] = d[0];
    slopes[table.length - 1][c] = d.at(-1);
    for (let i = 1; i + 1 < table.length; i++) {
      if (d[i - 1] * d[i] <= 0) continue;
      const a = 2 * h[i] + h[i - 1], b = h[i] + 2 * h[i - 1];
      slopes[i][c] = (a + b) / (a / d[i - 1] + b / d[i]);
    }
  }
  return slopes;
}

export function createCurve(table) {
  const slopes = slopeTable(table);
  return (x, c) => {
    let i = 0;
    while (i < table.length - 2 && x > table[i + 1][0]) i++;
    const a = table[i], b = table[i + 1], span = b[0] - a[0];
    const t = clamp((x - a[0]) / span, 0, 1), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * a[c] + (t3 - 2 * t2 + t) * span * slopes[i][c]
      + (-2 * t3 + 3 * t2) * b[c] + (t3 - t2) * span * slopes[i + 1][c];
  };
}
