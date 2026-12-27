# Upper-body surface

Attached by `main.js` above the parametric torso with `attachUpperBody`; it can also be built standalone.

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
node tools/measure-reference.mjs path/to/reference.glb
```

| Table | Columns | Unit |
|---|---|---|
| `LANDMARKS` | `f` heights above floor, `s` distances from the shoulder joint | H |
| `TRUNK` | f, centre depth, 13 radii from front (0°) to back (180°) every 15° | H |
| `ARM` | s, lateral half-thickness, front half, back half, exponent | H, exponent unitless |
| `FINGERS`, `THUMB` | length, radius | H |
| `DIGIT` | fraction of digit length, radius multiplier | unitless |

Reference: `female-base-mesh-base_female.glb` (Innerscene Corp, CC0 1.0 per its
metadata), 1.592 m. It is measured only and is not part of the repository.

## Measured versus adjusted

Measured: trunk radii, joint positions, segment lengths, arm sections, finger
lengths and radii.

Adjusted by hand, so they differ from the reference:

- The side of the trunk is eased inward below the armpit, because the arms were
  lowered from ~43° to 12° (`FLANK_GAP`, `FLANK_SOFTNESS`).
- The lower pole of the breast is brought forward by up to 0.6 cm, centred 4 cm
  below the nipple line (`LOWER_POLE`). The 15° samples thin the underside to
  0.62 and 0.04 of the projection 2 and 4 cm below the nipple line; the
  anatomical surface scan `224629-FSAN-1-surface.stl` keeps 0.86–0.91 and
  0.40–0.65 there. Apex, projection and upper pole stay as measured.
- The upper arm near the shoulder is slimmed laterally by up to 12%.
- The shoulder is a Hermite blend through a deltoid ring, then bi-Laplacian
  fairing. It is not a measured surface.
- Finger radius is capped to 46% of its knuckle slot and thumb radius to 0.0075 H.
- Palm breadth comes from knuckle joint spacing.
- The bust is a smooth forward offset (`BUST`) fitted to a second reference
  scan, assuming 1 STL unit = 1 cm.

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

- No UVs, skin weights or joints; fixed pose with straight elbows.
- The armpit and finger webs are sharp creases, and a slight ridge remains on
  the deltoid.
- Arms are left out of `body.meshes`, so skirt fitting ignores them. Skirt and
  arm collision is not handled.
- No head, nails or surface anatomy detail.
