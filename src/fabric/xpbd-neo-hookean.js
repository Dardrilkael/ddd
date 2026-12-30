/**
 * Reduced surface Neo-Hookean material solved with XPBD.
 *
 * Direct links control principal stretch, second-neighbour links control
 * in-surface shear, and triangle constraints control areal (surface-volume)
 * change. This is a coarse membrane model for the rendered skin, not a
 * tetrahedral 3-D continuum FEM solver.
 *
 * Packed links are [a, b, restLength, stiffnessWeight]. Packed triangles are
 * [a, b, c, restArea, materialWeight]. All positions are rest + displacement.
 */
const MIN_STRETCH = 0.2;
const MAX_STRETCH = 4;
const SHEAR_MODULUS = 0.85;
const BULK_MODULUS = 1.4;
const EDGE_COMPLIANCE = 1e-5;
const AREA_COMPLIANCE = 1.6e-5;

const massAt = (inverseMass, index) => inverseMass ? inverseMass[index] : 1;

/**
 * Project one XPBD step of the coarse membrane.
 * Lambda arrays are caller-owned scratch buffers and are cleared per step.
 */
export function solveNeoHookeanXPBD(
  displacement,
  home,
  links,
  triangles,
  inverseMass,
  dt,
  complianceScale = 1,
  iterations = 5,
  linkLambda = null,
  areaLambda = null
) {
  if (!(dt > 0)) return 0;
  const linkCount = links.length / 4;
  const triangleCount = triangles.length / 5;
  if (!linkCount && !triangleCount) return 0;

  const linkMultipliers = linkLambda && linkLambda.length === linkCount
    ? linkLambda : new Float64Array(linkCount);
  const areaMultipliers = areaLambda && areaLambda.length === triangleCount
    ? areaLambda : new Float64Array(triangleCount);
  linkMultipliers.fill(0);
  areaMultipliers.fill(0);

  const safeCompliance = Math.max(0.05, Math.min(4, Number(complianceScale) || 1));
  const inverseDtSq = 1 / (dt * dt);
  let maxStrain = 0;

  for (let iteration = 0; iteration < iterations; iteration++) {
    // Logarithmic edge strain: the 1-D restriction of the membrane material.
    for (let link = 0; link < links.length; link += 4) {
      const id = link / 4;
      const aId = links[link], bId = links[link + 1];
      const restLength = links[link + 2];
      const weight = Math.max(0.05, links[link + 3]);
      const a = aId * 3, b = bId * 3;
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
      const compliance = EDGE_COMPLIANCE * safeCompliance
        / Math.max(0.05, tangent * restLength * restLength * weight);
      const alpha = compliance * inverseDtSq;
      const invA = massAt(inverseMass, aId);
      const invB = massAt(inverseMass, bId);
      const gradientSq = (invA + invB) / (length * length);
      const deltaLambda = (-strain - alpha * linkMultipliers[id]) / (gradientSq + alpha);
      linkMultipliers[id] += deltaLambda;

      const gx = x / (length * length);
      const gy = y / (length * length);
      const gz = z / (length * length);
      displacement[a] -= invA * gx * deltaLambda;
      displacement[a + 1] -= invA * gy * deltaLambda;
      displacement[a + 2] -= invA * gz * deltaLambda;
      displacement[b] += invB * gx * deltaLambda;
      displacement[b + 1] += invB * gy * deltaLambda;
      displacement[b + 2] += invB * gz * deltaLambda;
    }

    // Logarithmic areal strain. Its three gradients distribute correction
    // across the whole triangle, rather than pulling only one edge pair.
    for (let tri = 0; tri < triangles.length; tri += 5) {
      const id = tri / 4;
      const aId = triangles[tri], bId = triangles[tri + 1], cId = triangles[tri + 2];
      const restArea = triangles[tri + 3];
      const materialWeight = Math.max(0.05, triangles[tri + 4]);
      const a = aId * 3, b = bId * 3, c = cId * 3;

      const e1x = home[b] + displacement[b] - home[a] - displacement[a];
      const e1y = home[b + 1] + displacement[b + 1] - home[a + 1] - displacement[a + 1];
      const e1z = home[b + 2] + displacement[b + 2] - home[a + 2] - displacement[a + 2];
      const e2x = home[c] + displacement[c] - home[a] - displacement[a];
      const e2y = home[c + 1] + displacement[c + 1] - home[a + 1] - displacement[a + 1];
      const e2z = home[c + 2] + displacement[c + 2] - home[a + 2] - displacement[a + 2];

      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const twiceArea = Math.max(2e-10, Math.hypot(cx, cy, cz));
      const area = 0.5 * twiceArea;
      const strain = Math.log(Math.max(0.05, area / restArea));
      maxStrain = Math.max(maxStrain, Math.abs(strain));

      const nx = cx / twiceArea, ny = cy / twiceArea, nz = cz / twiceArea;
      // Gradients of area with respect to b and c; a gets the negative sum.
      const gbx = 0.5 * (e2y * nz - e2z * ny);
      const gby = 0.5 * (e2z * nx - e2x * nz);
      const gbz = 0.5 * (e2x * ny - e2y * nx);
      const gcx = 0.5 * (ny * e1z - nz * e1y);
      const gcy = 0.5 * (nz * e1x - nx * e1z);
      const gcz = 0.5 * (nx * e1y - ny * e1x);
      const invArea = 1 / area;
      const g0x = -(gbx + gcx) * invArea;
      const g0y = -(gby + gcy) * invArea;
      const g0z = -(gbz + gcz) * invArea;
      const g1x = gbx * invArea, g1y = gby * invArea, g1z = gbz * invArea;
      const g2x = gcx * invArea, g2y = gcy * invArea, g2z = gcz * invArea;

      const invA = massAt(inverseMass, aId);
      const invB = massAt(inverseMass, bId);
      const invC = massAt(inverseMass, cId);
      const gradientSq = invA * (g0x * g0x + g0y * g0y + g0z * g0z)
        + invB * (g1x * g1x + g1y * g1y + g1z * g1z)
        + invC * (g2x * g2x + g2y * g2y + g2z * g2z);
      const compliance = AREA_COMPLIANCE * safeCompliance
        / Math.max(1e-7, BULK_MODULUS * restArea * materialWeight);
      const alpha = compliance * inverseDtSq;
      const deltaLambda = (-strain - alpha * areaMultipliers[id]) / (gradientSq + alpha);
      areaMultipliers[id] += deltaLambda;

      displacement[a] += invA * g0x * deltaLambda;
      displacement[a + 1] += invA * g0y * deltaLambda;
      displacement[a + 2] += invA * g0z * deltaLambda;
      displacement[b] += invB * g1x * deltaLambda;
      displacement[b + 1] += invB * g1y * deltaLambda;
      displacement[b + 2] += invB * g1z * deltaLambda;
      displacement[c] += invC * g2x * deltaLambda;
      displacement[c + 1] += invC * g2y * deltaLambda;
      displacement[c + 2] += invC * g2z * deltaLambda;
    }
  }
  return maxStrain;
}
