# GLB shoulder surface matching analysis

**Branch:** `feature/textures`  
**Reference:** `reference-materials/female-base-mesh-base_female.glb`  
**Scope:** measure the reference shoulder surface and identify why the current generated shoulder is still only an approximation. This report is analytical; it does not modify the reference GLB.

## Main finding

The earlier six-radius shoulder approximation was not close enough to the GLB. It matched selected landmarks and section extents but discarded the angular contour and the section's offset from the humeral axis.

The current implementation addresses that limitation with a dense shoulder profile: 26 axial stations, each storing a lateral/anterior section-centre offset and 72 radial contour samples. The target contours come from the combined clavicle, acromion and upper-arm skin-influence region. The remaining torso-to-arm bridge is still a Hermite loft, so this is a much closer surface approximation, not a vertex-identical copy of the reference.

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

The trunk extractor selects non-arm-dominant faces and samples 23 horizontal height sections, including dense clavicle/trapezius stations, using 25 angular directions from front to back at 7.5-degree intervals. The generator then applies analytic clavicle, acromion, scapular and trapezius relief fields to this torso surface.

Those relief fields are useful controls, but their Gaussian shapes are not directly sampled from the GLB. They cannot reproduce the reference's complete upper-back and shoulder-roof contour by themselves.

### 3. The new profile is higher dimensional, but still approximated

`SHOULDER` in `src/fabric/upper-body/profiles.js` stores 26 axial stations. Each row contains two section-centre offsets and 72 radial contour samples at 5-degree intervals. At runtime, angular and axial interpolation reconstruct the section in the humeral local frame.

The extractor combines faces whose vertices have a total clavicle/acromion/upper-arm influence of at least 0.08. It builds a local convex envelope from points within 0.09 H of the humeral-axis section, finds the area centroid, and samples rays from that centroid. This yields a full angular contour for the proximal stations that were previously open around the humeral axis.

The convex envelope removes concavities and disconnected local detail. The torso-to-arm bridge is still a Hermite loft with bi-Laplacian fairing, rather than a direct retopologized copy of the GLB patch. Thus the profile captures much more of the reference shape, but does not yet guarantee close vertex-level similarity.

The 12% lateral proximal-arm trim is now pose-dependent: it is fully active at DDD's 12-degree rest pose and fades smoothly to zero at the source GLB's approximately 43-degree A-pose. It therefore no longer contaminates like-for-like reference-pose comparisons.

## Remaining work for closer surface matching

The following steps are now implemented:

1. The extractor combines the clavicle, acromion and upper-arm skin-influence region using a total per-vertex weight threshold of 0.08.
2. It samples perpendicular to the humeral axis at 26 stations from 2% to 52% of upper-arm length.
3. Each section is converted to a local convex envelope, centred at its area centroid, and sampled at 72 angular directions. The centre offset and radial contour are exported in `SHOULDER`.
4. The runtime interpolates axially and angularly, then maps the measured section into DDD's 12-degree humeral frame. The pose-specific 12% lateral clearance trim remains separate.
5. Geometry tests check finite profile data, station order, topology, self-intersections and unchanged distal registration.

The next accuracy steps are to compare the generated surface against the GLB in the same local coordinate frame, identify where the convex envelope is too full, and replace the Hermite torso-to-arm bridge with a constrained surface fit. For near-vertex-level similarity, a retargeted 3D shoulder patch with a topology-aware transition will ultimately outperform radial sections.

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
