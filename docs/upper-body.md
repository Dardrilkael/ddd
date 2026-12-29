# Upper-body surface

Opt-in module in `src/fabric/upper-body/`. It is not wired into the app.

```js
import {attachUpperBody} from './upper-body/upper-body.js';
const upper = attachUpperBody({THREE, body, bodyGroup, material}); // upper.dispose()
```

`createUpperBodyGeometry()` with no arguments builds it standalone.

## Coordinates and units

Studio space: Z up, +Y front, body-left is -X. Table values are fractions of
stature `H`. Scene units = fraction × `H`.

| Parameter | Default | Source |
|---|---|---|
| `floorZ` | -4.54 scene units | `FOOT_BASELINE - 4` in `parametric-body.js` |
| `stature` (H) | 7.68 scene units | fit of reference to existing hips and waist (4.82 units/m) |
| depth offset without a seam | -0.026 H | same fit; with a seam it is taken from the seam |
| `abductionDegrees` | 12 | chosen rest pose; the reference A-pose is about 43 |
| accepted seam height | 0.60–0.68 H | your torso top is at 0.643 H |

## Parameters

`profiles.js` is generated. Do not edit it by hand:

```bash
node tools/measure-reference.mjs reference-materials/female-base-mesh-base_female.glb
```

| Table | Columns | Unit |
|---|---|---|
| `LANDMARKS` | `f` heights above floor, `s` distances from the shoulder joint | H |
| `TRUNK` | f, centre depth, 25 radii from front (0°) to back (180°) every 7.5° | H |
| `ARM` | s, lateral half-thickness, front half, back half, exponent | H, exponent unitless |
| `SHOULDER` | s, section-centre lateral/anterior offsets, 72 radial contour samples at 5° spacing | H |
| `LANDMARKS` | clavicle root, acromion/AC point, humeral joint, elbow, wrist | H |
| `FINGERS`, `THUMB` | length, radius | H |
| `DIGIT` | fraction of digit length, radius multiplier | unitless |
| `HEAD` | height above neck, +Y centreline offset, 25 radial samples from front to back at 7.5° steps | H |

Reference: `reference-materials/female-base-mesh-base_female.glb` (Innerscene
Corp, CC0 1.0 per its metadata), 1.592 m. The GLB is retained as measurement
input; runtime generation uses its extracted profile tables, not its raw mesh.

## Measured versus adjusted

Measured: trunk radii, clavicle/acromion and limb joint positions, segment lengths,
arm sections, finger lengths and radii.

Adjusted by hand, so they differ from the reference:

- The side of the trunk is eased inward below the armpit. Proximal lateral
  arm width receives up to 12% pose clearance at DDD's 12° rest pose, fading
  smoothly to zero at the GLB's approximately 43° A-pose. The anterior/posterior
  radii and shoulder contour continue to follow the measured GLB sections.
- The shoulder ring now uses the combined GLB shoulder surface profile:
  26 axial stations, each with a measured section-centre offset and 72 radial
  contour samples. The torso-to-arm bridge remains a Hermite loft and is
  locally bi-Laplacian faired; no symmetric Gaussian deltoid bump is added.
- The clavicle, acromion and trapezius fields are blended into the same continuous
  torso surface. The upper-arm, elbow, wrist and hand registration remain fixed.
- Finger radius is capped to 46% of its knuckle slot and thumb radius to 0.0075 H.
- Palm breadth comes from knuckle joint spacing.
- The bust is a smooth forward offset (`BUST`) fitted to a second reference
  scan, assuming 1 STL unit = 1 cm.

## Shoulder form controls

`shoulderMuscle` defaults to `1.0` and accepts `0..1.5`. It blends the arm-only
ring toward the full angular contour measured from the combined GLB girdle and
upper-arm surface. A value of `1.0` uses the extracted contour; `0` retains the
arm-only profile; values above `1.0` extrapolate the contour difference.
`shoulderRelief` controls the clavicle, acromion, scapular blade/spine and
trapezius fields. Clavicle, acromion and humeral joint positions remain measured
rig landmarks.

## Head and shoulder extraction

The measurement tool samples horizontal head sections above the neck-top
landmark. Each section is reduced to a 2D outer convex hull, then sampled along
25 radial directions. Two restrained angular and vertical Laplacian passes
reduce triangle-density noise; the source GLB itself is never smoothed or edited.

The arm-only section table retains lateral/front/back radii for the tubular
upper arm. In addition, the shoulder extractor selects vertices with combined
clavicle, acromion and upper-arm skin influence above 0.08, slices perpendicular
to the humeral axis at 26 stations from 2% to 52% of upper-arm length, and builds
a local convex envelope from the section points. Each envelope is sampled at
72 angular directions around its area centroid, preserving its offset from the
bone axis and its asymmetric contour. One axial and one circular angular pass
reduce triangulation noise. The convex envelope deliberately removes shallow
concavities, so the resulting table is a close radial surface approximation,
not a copy of the original triangulated patch.

## Construction

- Trunk and neck: loft of measured radial sections on 168 columns. The coarse
  angular sampling deliberately carries no fine surface detail.
- Arms: lofted from a 72-vertex opening cut in the trunk, so the edges are shared.
- Hands: the knuckle ring splits into four finger loops with shared web edges;
  the thumb grows from a 24-vertex opening in the radial side of the palm.
- Table slopes are computed (Fritsch–Carlson), so curves cannot overshoot.
- Left arm: exact mirror of the right.

## Seam with the existing torso

Positions are copied from the top ring, a Hermite correction matches the
vertical slope, and normals are copied. The torso is not modified. The waist
cap is hidden while attached.

## Limitations

- No UVs, skin weights or joints; fixed pose with straight elbows. The 72-ray shoulder profile uses a convex section envelope and therefore does not preserve concave surface details or original triangle-level topology. The head is a parametric radial loft of the measured silhouette, not a copy of the reference's facial rig or fine facial meshes.
- The armpit and finger webs are sharp creases, and a slight ridge remains on
  the deltoid.
- Arms are left out of `body.meshes`, so skirt fitting ignores them. Skirt and
  arm collision is not handled.
- No head, nails or surface anatomy detail.
