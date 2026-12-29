# Shoulder construction: reference analysis and procedural plan

## Scope

The symmetric-average STL used for the lower-body/torso work does not include the shoulder girdle. It is not a source for shoulder width, deltoid volume, acromion position, or scapular shape. It may still be used for the torso seam below the missing region, but shoulder measurements must come from a reference that actually contains the shoulders.

The current upper-body profile source is the rigged `female-base-mesh-base_female.glb` recorded in `src/fabric/upper-body/profiles.js`. Keep this as the primary measurement source for DDD. The MakeHuman assets listed below are independent anatomical/proportion checks, not geometry to copy into the project.

## Comparison with existing DDD generators

- Legs and feet in `src/fabric/parametric-body.js` are built from measured section/profile tables, interpolated with Hermite curves and evaluated on a continuous parametric surface.
- Arms in `tools/measure-reference.mjs` are measured by slicing the reference mesh perpendicular to the upper-arm/forearm axes. Each section is reduced to a superellipse profile; `ARM` then drives the generated rings.
- The shoulder was the exception. `buildArm()` joined the torso opening to an arm ring using a broad Hermite dome. A separate Gaussian deltoid offset added further volume. The cap's end station was fixed at `0.078 H`, which is about 53% of the measured shoulder-to-elbow length (`LANDMARKS.elbow = 0.1463 H`). The proximal arm profile itself began at 20% of the upper-arm length, leaving the shoulder-root taper undersampled.

## Reference check

The MakeHuman CC0 base mesh and its default rig provide a useful independent proportion check:

- Base mesh: `makehuman/data/3dobjs/base.obj`
- Rig: `makehuman/data/rigs/default.mhskel`
- Shoulder muscle targets: `makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-decr.target` and `l-upperarm-shoulder-muscle-incr.target`
- Asset license: `LICENSE.md` (bundled base meshes and targets are CC0 1.0)

The average vertex position of MakeHuman's `upperarm01.L____head` joint group is approximately 0.099 of its mesh stature from the midline. DDD's measured `shoulderJointX` is 0.0973 H. This is close enough that the humeral joint origin should not be moved inward just to make the shoulder look smaller. First correct the surface cap and its soft-tissue volume while keeping the arm, wrist and hand registration fixed.

## Direct measurement of the GLB shoulder

The read-only analyzer `tools/analyze-shoulder-reference.mjs` reads the source GLB's
skinned body primitive and rig. It reports landmark vectors, joint-weight support,
humeral-axis sections, horizontal sections and lateral sagittal cuts. Run it with:

```bash
node tools/analyze-shoulder-reference.mjs reference-materials/female-base-mesh-base_female.glb
```

The analysis uses the GLB's `+Y` up, `+Z` front and `+X` left convention. Measured
stature is 1.5919 m. The left-side rig landmarks are:

| Landmark | x / H | Height / H | Front depth / H |
|---|---:|---:|---:|
| `clavicle.L` | 0.0147 | 0.8022 | 0.0134 |
| `shoulder01.L` (AC/acromion) | 0.0576 | 0.8139 | 0.0135 |
| `upperarm01.L` (humeral joint) | 0.0973 | 0.7924 | 0.0130 |
| `lowerarm01.L` (elbow) | 0.1963 | 0.6847 | 0.0154 |

The clavicle-to-acromion vector is `[+0.0429, +0.0117, +0.0001] H`: about 68.3 mm
lateral and 18.6 mm superior over a 70.8 mm span. The acromion-to-humeral-joint
vector is `[+0.0397, -0.0215, -0.0005] H`: about 63.2 mm lateral and 34.2 mm
inferior over a 71.8 mm span. The measured upper-arm length is 0.1463 H (232.9 mm).

### The shoulder is a blended girdle, not an arm shell

The rig has four left-side influences across this region:

| Joint | Vertices with weight > 0.01 | Dominant-weight vertices | Sum of its vertex weights |
|---|---:|---:|---:|
| `clavicle.L` | 1,175 | 40 | 153.9 |
| `shoulder01.L` | 985 | 31 | 121.4 |
| `upperarm01.L` | 1,920 | 531 | 489.7 |
| `upperarm02.L` | 1,750 | 960 | 892.9 |

The clavicle and shoulder joints affect many vertices but own very few as the
largest individual influence. At a minimum weight of 0.15, their 2nd–98th-percentile
support spans `clavicle.L`: x 0.0135–0.0897 H and height 0.7878–0.8489 H;
`shoulder01.L`: x 0.0384–0.1225 H and height 0.7801–0.8357 H. These are broad,
overlapping fields, not separate hard-edged parts.

At weight 0.30, both girdle influences become much more anterior: their measured
front-depth ranges are +0.0215 to +0.0449 H (clavicle) and +0.0176 to +0.0508 H
(shoulder01). Their high-weight support does not describe a separate posterior
scapular shell. The posterior shoulder must therefore be read from the continuous
surface contour and its lower-weight transitions, not from dominant-bone labels.

### Humeral-axis section asymmetry

Sections perpendicular to the humeral axis were sampled through faces associated
with the clavicle, shoulder and upper-arm influences. The table gives the
2nd–98th-percentile lateral and posterior/anterior bounds relative to the
humeral-joint axis. Positive posterior/anterior values point forward.

| Distance from humeral joint | Lateral bounds / H | Posterior–anterior bounds / H |
|---:|---:|---:|
| -0.015 H | -0.0308 to +0.0261 | -0.0357 to +0.0497 |
| 0 | -0.0312 to +0.0302 | -0.0359 to +0.0527 |
| +0.015 H | -0.0301 to +0.0311 | -0.0377 to +0.0463 |
| +0.030 H | -0.0255 to +0.0295 | -0.0324 to +0.0282 |
| +0.045 H | -0.0239 to +0.0272 | -0.0283 to +0.0265 |
| +0.060 H | -0.0238 to +0.0247 | -0.0262 to +0.0249 |

The anterior extent decreases from 0.0527 H (83.9 mm) at the joint to 0.0282 H
(44.9 mm) by +0.030 H (47.8 mm down the arm). Over the same interval, the
posterior extent changes from 0.0359 H (57.1 mm) to 0.0324 H (51.6 mm). In other
words, the front fullness is concentrated close to the humeral head and fades
quickly, while the posterior contour persists farther down the proximal arm.
This is asymmetric; a single centred radial Gaussian cannot describe both sides.

### Shoulder roof and lateral transition

In the combined GLB surface, horizontal half-width is 0.1361 H at height 0.795 H,
0.1230 H at 0.810 H and 0.0974 H at 0.825 H. These cuts include the reference's
approximately 43-degree A-pose arms, so they describe the combined shoulder
envelope rather than an isolated torso width.

The lateral sagittal cuts reveal where the torso surface gives way to the arm:
at +0.025 H (39.8 mm) beyond the acromion, the torso-only cut reaches 0.8221 H;
at +0.040 H (63.7 mm), its top is only 0.8022 H. At that same lateral offset,
the combined surface continues to 0.8249 H. At +0.055 H (87.6 mm), the
torso-only cut has no remaining triangles in this height band, while the
combined surface is still present. The outer roof is therefore carried by the
upper-arm/shoulder cap rather than by the trunk alone.

### Implications for DDD

1. Keep the clavicle, acromion and humeral landmarks fixed. The GLB's geometry
   gives a long diagonal clavicle-to-acromion span followed by an inferolateral
   acromion-to-humerus span.
2. Treat the anterior deltoid as a proximal, strongly tapered lobe. Its surface
   contribution should peak close to the humeral head and diminish substantially
   by about 0.03 H down the upper arm.
3. Keep the posterior shoulder broader for longer, blending it into the scapular
   and trapezius plane instead of making it a mirror of the anterior lobe.
4. Continue the outer shoulder roof into the upper-arm surface. Do not try to
   create the full shoulder breadth by widening the torso or by adding a
   disconnected cap.
5. Use the GLB's shoulder/clavicle weights as soft spatial fields, not as
   categorical triangle ownership. Their influence is intentionally blended.

The section bounds are robust contour summaries, not anatomical muscle
segmentation or a claim that each skin-weight group corresponds to one muscle.
The A-pose and the face-ownership rule used for torso-only cuts are also
preserved in the measurements; these constraints matter when comparing with
DDD's lower-abduction procedural pose.

## Implemented shoulder iterations

1. The shoulder loft ends at 42% of the measured shoulder-to-elbow length (`0.42 * LANDMARKS.elbow`), approximately 0.061 H, with 28 loft rows.
2. The bridge crown passes through the proximal humeral section at about 0.0146 H from the joint.
3. The symmetric Gaussian deltoid bump and six-radius `SHOULDER_SECTION` approximation have been removed. They are replaced by `SHOULDER`: 26 measured humeral-axis stations from 0.00293 H to 0.07607 H, each with a two-dimensional section-centre offset and 72 radial samples at 5-degree intervals.
4. The extractor selects the combined clavicle/acromion/upper-arm influence region (total skin weight at least 0.08), slices perpendicular to the humeral axis, creates a local convex envelope, and samples that envelope around its area centroid. One axial and one circular angular smoothing pass reduce triangulation noise. The convex envelope is a deliberate approximation; it removes local concavities and does not reproduce the original GLB triangle topology.
5. The runtime interpolates the radial contour both axially and angularly, then transforms it into DDD's humeral frame. The proximal lateral clearance trim now depends on arm pose: 12% at DDD's 12-degree rest pose, fading smoothly to zero at the GLB's approximately 43-degree A-pose. This keeps the default lowered-arm clearance without narrowing the reference-pose overlay.
6. The clavicle root and lateral `shoulder01.L` joint remain measured rig landmarks. The clavicle sweep is interpolated between them; lateral acromial and posterior neck-to-acromion trapezius fields remain continuous.
7. The original torso opening, arm axis, shoulder origin, elbow, wrist and SDF hand registration remain unchanged. `tools/test-upper-body.mjs` checks the profile dimensions, centre offsets, topology, self-intersections and unchanged distal registration.

## Remaining validation

The GLB is stored in `reference-materials/female-base-mesh-base_female.glb`. Regenerate its profiles with `node tools/measure-reference.mjs reference-materials/female-base-mesh-base_female.glb`; the script now includes the clavicle and AC/acromion landmarks as well as the denser proximal-arm and head profiles.

The structural tests cover the new shoulder form and multiple dependent systems. Visual inspection remains important: compare front, side, rear and three-quarter views in the neutral pose and at 45/90 degrees, checking that the deltoid cap reads as a continuous shoulder rather than a separate bump and that the trapezius/clavicle contours do not create ridges.

## References

- [MakeHuman base mesh](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/3dobjs/base.obj)
- [MakeHuman default rig](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/rigs/default.mhskel)
- [MakeHuman shoulder muscle decrease target](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-decr.target)
- [MakeHuman shoulder muscle increase target](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-incr.target)
- [MakeHuman asset license](https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.md)
