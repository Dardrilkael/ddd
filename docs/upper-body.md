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
| `TRUNK` | f, centre depth, 13 radii from front (0°) to back (180°) every 15° | H |
| `ARM` | s, lateral half-thickness, front half, back half, exponent | H, exponent unitless |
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

- The side of the trunk is eased inward below the armpit, and proximal lateral
  arm width is trimmed by up to 12%, because the reference A-pose is lowered to
  DDD's 12° pose (`FLANK_GAP`, `FLANK_SOFTNESS`). The anterior/posterior radii
  still follow the measured GLB shoulder sections.
- The shoulder bridge is a Hermite blend through the measured humeral-head
  section and the proximal-arm profile, then local bi-Laplacian fairing. Its
  anterior, lateral and posterior radii are blended toward the combined GLB
  shoulder sections; a symmetric Gaussian deltoid bump is not added.
- The clavicle, acromion and trapezius fields are blended into the same continuous
  torso surface. The upper-arm, elbow, wrist and hand registration remain fixed.
- Finger radius is capped to 46% of its knuckle slot and thumb radius to 0.0075 H.
- Palm breadth comes from knuckle joint spacing.
- The bust is a smooth forward offset (`BUST`) fitted to a second reference
  scan, assuming 1 STL unit = 1 cm.

## Shoulder form controls

`shoulderMuscle` defaults to `1.0` and accepts `0..1.5`. It blends the arm-only
proximal profile toward six measured combined-shoulder sections from the GLB:
lateral half-width, anterior radius and posterior radius at each humeral-axis
station. A value of `1.0` uses the measured target sections; `0` retains the
arm-only section; values above `1.0` extrapolate the correction. `shoulderRelief`
controls the clavicle, acromion, scapular blade/spine and trapezius surface fields.
The clavicle root and lateral AC/acromion landmark are measured from the GLB rig.

## Head and shoulder extraction

The measurement tool samples horizontal head sections above the neck-top
landmark. Each section is reduced to a 2D outer convex hull, then sampled along
25 radial directions. Two restrained angular and vertical Laplacian passes
reduce triangle-density noise; the source GLB itself is never smoothed or edited.

The proximal arm is sampled densely from 2% through 34% of upper-arm length.
Front and back radii are measured independently from the humeral axis, retaining
the reference's anterior shoulder fullness. A light axial Laplacian pass
regularizes section-to-section noise while preserving measured endpoints.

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

- No UVs, skin weights or joints; fixed pose with straight elbows. The head is a parametric radial loft of the measured silhouette, not a copy of the reference's facial rig or fine facial meshes.
- The armpit and finger webs are sharp creases, and a slight ridge remains on
  the deltoid.
- Arms are left out of `body.meshes`, so skirt fitting ignores them. Skirt and
  arm collision is not handled.
- No head, nails or surface anatomy detail.
