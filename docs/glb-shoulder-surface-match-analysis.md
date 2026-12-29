# GLB shoulder surface matching analysis

**Branch:** `feature/textures`  
**Reference:** `reference-materials/female-base-mesh-base_female.glb`  
**Scope:** measure the reference shoulder surface and identify why the current generated shoulder is still only an approximation. This report is analytical; it does not modify the reference GLB.

## Main finding

The current shoulder is not yet a close geometric reconstruction of the GLB. It matches selected landmark positions and a few cross-section extents, but it does not reproduce the reference's complete shoulder surface.

The central limitation is the measurement representation: the current generator combines a torso surface and an arm surface, then joins them with a synthetic Hermite shoulder loft. The reference GLB has a continuous, overlapping clavicle/acromion/upper-arm surface. Reducing that surface to a few radial dimensions cannot preserve its full contour.

## Reference rig and landmark measurements

The GLB has stature 1.5919 m and uses +Y up, +Z forward, +X toward the left shoulder. World-space landmarks, normalized by stature:

| Landmark | x / H | Height / H | Front depth / H |
|---|---:|---:|---:|
| `clavicle.L` | 0.0147 | 0.8022 | 0.0134 |
| `shoulder01.L` (AC/acromion) | 0.0576 | 0.8139 | 0.0135 |
| `upperarm01.L` (humeral joint) | 0.0973 | 0.7924 | 0.0130 |
| `lowerarm01.L` (elbow) | 0.1963 | 0.6847 | 0.0154 |

The clavicle-to-acromion vector is `[+0.0429, +0.0117, +0.0001] H`, a 70.8 mm span. The acromion-to-humeral-joint vector is `[+0.0397, -0.0215, -0.0005] H`, a 71.8 mm span. Upper-arm joint-to-elbow length is 0.1463 H.

These landmarks should remain fixed during surface reconstruction.

## What the GLB skin weights tell us

The relevant left-side influences overlap substantially:

| Joint | Vertices with influence above 0.01 | Dominant-weight vertices |
|---|---:|---:|
| `clavicle.L` | 1,175 | 40 |
| `shoulder01.L` | 985 | 31 |
| `upperarm01.L` | 1,920 | 531 |
| `upperarm02.L` | 1,750 | 960 |

At an influence threshold of 0.15, the clavicle influence covers x 0.0135–0.0897 H and height 0.7878–0.8489 H. The shoulder influence covers x 0.0384–0.1225 H and height 0.7801–0.8357 H. These are broad, overlapping fields, not separate rigid pieces. At threshold 0.30, the high-weight clavicle and shoulder01 areas are predominantly anterior.

There is no separately named scapula joint in the selected rig. Posterior shoulder and scapular shape must be read from the continuous surface and the overlapping low-weight region, not inferred from a dominant-bone label.

## Geometric asymmetry in the reference

The existing quantitative analyzer samples planes perpendicular to the humeral axis. Positive depth is anterior.

| Distance from humeral joint | Lateral half-width / H | Anterior reach / H | Posterior reach / H |
|---:|---:|---:|---:|
| -0.015 H | 0.0308 | 0.0497 | 0.0357 |
| 0 | 0.0312 | 0.0527 | 0.0359 |
| +0.015 H | 0.0311 | 0.0463 | 0.0377 |
| +0.030 H | 0.0295 | 0.0282 | 0.0324 |
| +0.045 H | 0.0272 | 0.0265 | 0.0283 |
| +0.060 H | 0.0247 | 0.0249 | 0.0262 |

At the humeral joint, the anterior reach is about 83.9 mm and the posterior reach is about 57.1 mm. By 0.030 H down the upper arm, anterior reach has fallen to about 44.9 mm while posterior reach remains about 51.6 mm. The front and rear are distinctly different profiles.

The combined GLB shoulder half-width is 0.1361 H at height 0.795 H, 0.1230 H at 0.810 H and 0.0974 H at 0.825 H. At 0.810 H the torso-only half-width is 0.0854 H, so the upper-arm/shoulder surface contributes a substantial part of the outer roof.

The source GLB is in an approximately 43-degree A-pose. DDD currently builds the arms at 12 degrees. The shoulder's local shape must therefore be transformed in the humeral frame; copying its world-space outline would place the shoulder incorrectly in DDD.

## Why the current reconstruction still differs

### 1. Arm profile extraction is intentionally simplified

In `tools/measure-reference.mjs`, `armFaces` selects faces by dominant upper-arm/forearm bone ownership. Each cross-section is reduced to four values: lateral half-width, anterior radius, posterior radius and a superellipse exponent. The extractor probes four diagonal directions to fit that exponent.

This is appropriate for a relatively tube-like arm. It cannot preserve local flattening, lobes, shallow concavities, or the full angular outline of the shoulder cap.

### 2. The trunk profile is extracted separately

The trunk extractor selects non-arm-dominant faces and samples horizontal height sections using 13 angular directions. The generator then applies analytic clavicle, acromion, scapular and trapezius relief fields to this torso surface.

Those relief fields are useful controls, but their Gaussian shapes are not directly sampled from the GLB. They cannot reproduce the reference's complete upper-back and shoulder-roof contour by themselves.

### 3. The current shoulder target is still low dimensional

`SHOULDER_SECTION` in `src/fabric/upper-body/upper-body.js` stores six axial stations with only three radial dimensions per station. It is more faithful than a symmetric Gaussian bump, but it still approximates each complete 2D section with a superellipse. The shoulder loft from the torso opening to the proximal arm remains a Hermite construction, not a fit to the reference shoulder surface.

The current 12% lateral proximal-arm trim is a separate pose-clearance adjustment for DDD's 12-degree pose. It is not a reference shape measurement.

## Required next measurement

The next extraction should preserve the complete cross-sectional outline rather than only its extents:

1. Use the GLB's combined shoulder-girdle and proximal-arm surface, selected from the clavicle, shoulder01 and upperarm skin influences. Keep the face/vertex-selection rule explicit and deterministic.
2. Slice perpendicular to the humeral axis at dense proximal stations. Use the humeral joint as the cross-section frame origin, with local lateral and anterior axes.
3. For each section, sample the outer contour at many angular directions (at least the 72 angular samples used by the procedural shoulder ring). Use ray/segment intersections against the section contour, not only min/max or percentile bounds.
4. Detect missing ray intersections and disconnected contours. Do not silently fill large missing angular regions or accept rays that hit the torso on the opposite side.
5. Export a dense axial-by-angular shoulder surface profile to a dedicated generated data table. Preserve the original GLB measurements and keep the reference asset immutable.
6. In the DDD generator, interpolate the measured profile in both axial position and angle, then map it into DDD's current humeral frame. Keep the 12-degree pose-clearance correction separate from the reference shape data.
7. Fit the trunk-to-arm bridge against the measured shoulder contour and test it in front, side, rear and three-quarter views. Keep self-intersection, manifold, shoulder-girdle and distal landmark tests enabled.

A dense radial section table is a practical next step, but it is still a surface approximation. If the goal is near-vertex-level similarity, the eventual target should be a retargeted 3D shoulder patch from the GLB, with a constrained transition to DDD's torso and arm topology.

## Acceptance criteria for the next iteration

- The reference shoulder profile is measured from the combined surface, not only arm-dominant faces.
- The generated shoulder retains anterior/posterior asymmetry at every sampled station.
- The lateral roof, posterior transition and anterior shoulder contour are compared against the GLB in aligned local coordinates.
- The 43-degree source pose is not confused with DDD's 12-degree output pose.
- Clavicle, acromion, humeral joint, elbow, wrist and hand registration remain anchored.
- No self-intersections, non-manifold edges or disconnected shells are introduced.
- Visual comparisons are inspected before claiming the geometry is close to the GLB.

## Related implementation

- `tools/measure-reference.mjs`: base trunk, arm, head and landmark profile extraction.
- `tools/analyze-shoulder-reference.mjs`: read-only GLB shoulder measurements and rig influence report.
- `src/fabric/upper-body/profiles.js`: current generated profiles.
- `src/fabric/upper-body/upper-body.js`: torso, arm and shoulder construction.
- `tools/test-upper-body.mjs`: manifold, self-intersection, shape and registration checks.
- `docs/shoulder-construction-analysis.md`: detailed measured landmarks and earlier implementation notes.
