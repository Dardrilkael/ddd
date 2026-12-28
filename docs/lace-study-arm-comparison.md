# Lace Study arm comparison and DDD integration decision

**Reviewed:** 2026-12-28

**Reference:** [sleepy-zone/sleepy-character-lab `research/lace-study`](https://github.com/sleepy-zone/sleepy-character-lab/tree/447b5132a03a0c4f7ee5bcda67415b244e775be0/research/lace-study)

This review compares the reference arm implementation with DDD's existing parametric upper body. It records why the reference hand was reused but the full reference arm should not replace DDD's arm/shoulder mesh.

## What the reference actually contains

The reference `arm.js` creates one implicit surface spanning the fingers, palm, wrist and a long proximal arm section. Its surface is sampled on a regular grid with a step of `0.038`; the original loop samples 475 Y slices, from `-5.65` through approximately `12.362`.

The positive-Y arm section is not a measured elbow/upper-arm anatomy model. For `y >= 0`, its cross-section is defined by two smooth radii, `rx(y)` and `rz(y)`. The resulting surface is a nearly elliptical tube whose radius grows monotonically toward the proximal end. The more detailed section table and tendon/pad terms are primarily in the negative-Y hand/palm region.

The companion `cloth.js` uses those same `rx/rz` functions to place the sleeve and project cloth particles against an elliptical arm collision surface. This is a good fit for the lace/sleeve interaction experiment, but it is not evidence of a separately modeled elbow joint or shoulder attachment.

The reference `hand.js` provides finger and wrist motion. In `main.js`, the arm group is rotated as a whole for viewing; there is no elbow or shoulder articulation rig in this study.

Relevant source files:
- [`arm.js`](https://github.com/sleepy-zone/sleepy-character-lab/blob/447b5132a03a0c4f7ee5bcda67415b244e775be0/research/lace-study/arm.js)
- [`cloth.js`](https://github.com/sleepy-zone/sleepy-character-lab/blob/447b5132a03a0c4f7ee5bcda67415b244e775be0/research/lace-study/cloth.js)
- [`hand.js`](https://github.com/sleepy-zone/sleepy-character-lab/blob/447b5132a03c4f7ee5bcda67415b244e775be0/research/lace-study/hand.js)
- [`main.js`](https://github.com/sleepy-zone/sleepy-character-lab/blob/447b5132a03a0c4f7ee5bcda67415b244e775be0/research/lace-study/main.js)

## What DDD already has

DDD's `src/fabric/upper-body/profiles.js` contains a measured arm profile in stature-relative units. The profile has explicit stations for:
- elbow: `s = 0.1463 H`
- wrist: `s = 0.28014 H`

The arm cross-section is not a generic circular tube. DDD interpolates half-thickness, front/back half-width and a superellipse exponent along the arm. `buildArm()` lofts this profile from a shoulder transition at `s = 0.078 H`, then joins that loft into the torso opening. Fairing relaxes the connected shoulder/trunk area. The hand itself is the separately fitted SDF surface.

This means DDD already has three elements the reference arm does not provide: an explicit elbow station, a cross-section profile measured along the arm, and a shoulder surface connected to the torso.

## Proportion comparison

At DDD's wrist station, the profile has half-thickness `0.00959 H` and half-width `0.0135 H`. At the shoulder-loft end (`s = 0.078 H`), the interpolated values are approximately `0.02285 H` and `0.02506 H`. Relative to the wrist, this is:
- thickness growth: approximately `2.38x`
- half-width growth: approximately `1.86x`

In the reference SDF, from its hand/wrist cut (`y = 0.42`) to the last sampled proximal section (`y = 12.362`), the two radii grow approximately `1.58x` and `1.85x`. The axes correspond to DDD's across-hand and depth directions respectively.

The reference profile therefore does not match DDD's shoulder envelope with a simple rigid or uniform scale. It would need an additional nonlinear radial deformation to meet DDD's shoulder boundary, and it still would not add an elbow landmark or articulated elbow.

## Integration decision

1. Keep DDD's measured parametric arm and connected shoulder/trunk topology. Replacing them with the reference tube would discard DDD's more specific elbow and shoulder data.
2. Keep the reference SDF hand and its hand articulation, fitted to DDD's wrist boundary and digit landmarks.
3. Do not add a flange or separate ring at the wrist. The hand/forearm transition should remain a clean, naturally blended junction.
4. Expose the DDD elbow center as an explicit geometry landmark so future elbow diagnostics or articulation can use the measured station without reverse-engineering the mesh.
5. Treat the reference arm profile as a comparison target for future silhouette tuning, not as a drop-in replacement for the DDD arm.

## Licensing

The adapted reference hand/SDF code remains subject to the PolyForm Noncommercial License 1.0.0 and its required notice, as recorded in `THIRD_PARTY_NOTICES.md`. This review does not broaden those permissions. Commercial use of the adapted reference code requires separate permission from the licensor.
