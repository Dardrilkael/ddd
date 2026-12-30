/**
 * Edge-based compressible Neo-Hookean material constraints solved with XPBD.
 *
 * Each coarse body-dynamics link carries a logarithmic strain constraint
 * C = ln(currentLength / restLength). Its tangent stiffness is the 1-D
 * restriction of a compressible Neo-Hookean energy (shear + volumetric terms).
 * This is deliberately a reduced surface-network approximation, not a
 * tetrahedral 3-D FEM discretisation.
 *
 * The solver uses packed Float64 displacement/home arrays and packed
 * [a,b,restLength] links. No per-frame objects or allocations are made.
 */
const MIN_STRETCH = 0.2;
const MAX_STRETCH = 4;
const SHEAR_MODULUS = 1.0;
const BULK_MODULUS = 0.35;

export function solveNeoHookeanXPBD(displacement, home, links, dt, complianceScale = 1, iterations = 3, lambda = null) {
  if (!(dt > 0) || !links.length) return 0;
  const count = links.length / 3;
  const multipliers = lambda && lambda.length === count ? lambda : new Float64Array(count);
  multipliers.fill(0);
  let maxStrain = 0;
  for (let iteration = 0; iteration < iterations; iteration++) {
    for (let link = 0; link < links.length; link += 3) {
      const id = link / 3;
      const a = links[link] * 3, b = links[link + 1] * 3;
      const restLength = links[link + 2];
      const x = home[b] + displacement[b] - home[a] - displacement[a];
      const y = home[b + 1] + displacement[b + 1] - home[a + 1] - displacement[a + 1];
      const z = home[b + 2] + displacement[b + 2] - home[a + 2] - displacement[a + 2];
      const length = Math.max(1e-9, Math.hypot(x, y, z));
      const stretch = Math.max(MIN_STRETCH, Math.min(MAX_STRETCH, length / restLength));
      const strain = Math.log(stretch);
      maxStrain = Math.max(maxStrain, Math.abs(strain));
      const inverseStretchSq = 1 / (stretch * stretch);
      const tangent = SHEAR_MODULUS * (1 + inverseStretchSq)
        + BULK_MODULUS * Math.max(0.1, 1 - strain) * inverseStretchSq;
      // Compliance scales inversely with the material tangent; clamp it to
      // prevent singular constraints when a link is severely compressed.
      const compliance = 1e-5 * complianceScale / Math.max(0.05, tangent * restLength * restLength);
      const alpha = compliance / (dt * dt);
      const deltaLambda = (-strain - alpha * multipliers[id]) / (2 / (length * length) + alpha);
      multipliers[id] += deltaLambda;
      const gx = x / (length * length), gy = y / (length * length), gz = z / (length * length);
      displacement[a] -= gx * deltaLambda;
      displacement[a + 1] -= gy * deltaLambda;
      displacement[a + 2] -= gz * deltaLambda;
      displacement[b] += gx * deltaLambda;
      displacement[b + 1] += gy * deltaLambda;
      displacement[b + 2] += gz * deltaLambda;
    }
  }
  return maxStrain;
}
