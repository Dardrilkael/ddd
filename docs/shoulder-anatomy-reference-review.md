# Shoulder anatomy reference review

**Reviewed:** 2026-12-28
**Target branch:** `feature/anatomical-hands-and-arms`

## Repository identification

The exact GitHub search result named `Humanoidd` is
[keaofronema1-jpg/Humanoidd](https://github.com/keaofronema1-jpg/Humanoidd).
Its tree identifies it as a Java/Forge Minecraft horror mod with creature entity and renderer classes, not a procedural human-body or anatomy project. It does not offer a useful shoulder-mesh implementation.

A second plausible name match,
[lchaumartin/HumanoidProceduralAnimation](https://github.com/lchaumartin/HumanoidProceduralAnimation),
is a Unity procedural-animation project. Its tracked files include a humanoid FBX, controller and procedural animation scripts. It is relevant to future joint animation/rig behavior, but not a source of a shoulder surface generator or anatomically sculpted shoulder topology.

Because the intended "Humanoid" repository URL was not specified, these projects should not be assumed to be the one the user intended.

## More relevant anatomy references inspected

### Freedom of Form — Anatomy3D Blender

Repository:
[Freedom-of-Form-Foundation/anatomy3d-blender](https://github.com/Freedom-of-Form-Foundation/anatomy3d-blender)

The README describes a work-in-progress Blender framework for anatomy design using biomechanical principles. The repository includes:
- `assets/bone_geometry_nodes.blend`
- `assets/muscle_geometry_nodes.blend`
- a Geometry Nodes wrapper named Geoscript, which represents geometry operations as typed functions.

This is useful as a *modeling architecture* reference: skeletal landmarks and muscle volumes can be represented as separate procedural inputs and then combined into a final surface. The tracked Python code mostly implements the Geometry Nodes wrapper; it does not expose a ready-made shoulder/deltoid generator in the visible source tree. The sample Geometry Nodes are stored in binary `.blend` assets and have not been treated as reusable DDD source.

**License:** the repository declares GPL-2.0. No code or binary Geometry Nodes assets from this project have been copied into DDD.

### Z-Anatomy — Models of Human Anatomy

Repository:
[Z-Anatomy/Models-of-human-anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy)

The README describes a navigable Blender anatomy atlas derived from BodyParts3D and other attributed sources. It is the most useful inspected source for checking the layering and surface relationships around the clavicle, scapula, deltoid, and upper arm. Its README describes CC-BY-SA 4.0 attribution/share-alike terms, while the repository's current `License.txt` points to a central Z-LICENSE document. The current central terms should be checked before any direct model or derivative asset is redistributed.

No Z-Anatomy model assets have been copied into DDD.

## DDD shoulder construction inspected

The current implementation is in `src/fabric/upper-body/upper-body.js` and `src/fabric/upper-body/profiles.js`.

DDD already has a strong topological foundation:
- The torso contains an arm opening with a fixed boundary loop.
- `buildArm()` lofts from that loop into the arm profile; it does not attach a disconnected shoulder object.
- The transition uses Hermite curves and blends the upper/outer portions through a deltoid station at `s = 0.004 H`.
- The shoulder-to-arm loft has 20 rows.
- Local fairing relaxes nine rings around the opening for 300 iterations.
- The arm profile has an explicit elbow station (`0.1463 H)) and continues to the wrist (`0.28014 H)).

That is preferable to importing a separate shoulder mesh: it preserves a continuous, manifold body and keeps the arm integrated with the torso.

## What is missing / what can improve

The current shoulder loft is driven by the trunk opening, a single localized deltoid station, and an arm cross-section profile. This gives a connected shoulder cap, but the muscle form is still fairly low-dimensional. The code does not yet expose independent anatomical control points for the clavicular, acromial, and spinal regions of the deltoid, or for the clavicle/acromion and scapular-spine silhouette.

Recommended next iteration, keeping one continuous mesh:

1. **Deltoid cap:** shape a broad, rounded lateral volume over the humeral head. It should be widest over the acromial/lateral region and taper smoothly down toward the deltoid insertion, rather than form a spherical bump at one ring.
2. **Anterior/posterior transitions:** introduce restrained front and rear lobes so the deltoid wraps around the shoulder instead of reading as a single symmetric tube. Blend them over multiple arm stations.
3. **Clavicle and acromion landmarks:** define shoulder-top and lateral transition landmarks in the local arm frame. Use these to stabilize the shoulder silhouette as arm abduction changes.
4. **Scapular/trapezius transition:** preserve the existing torso fairing but steer its upper/posterior curvature toward the rear shoulder mass. Avoid a hard seam or an isolated trapezius shell.
5. **Axillary fold:** retain the current lower-edge crease and improve the transition into the pectoral/lat region without closing or collapsing the armpit.
6. **Validation:** retain manifold and self-intersection checks; add silhouette/section assertions at front, side and three-quarter directions, and exercise multiple arm-abduction angles.

The practical implementation should use smooth angular and longitudinal influence fields over the existing loft rings. It should not create overlapping spheres, separate deltoid meshes, or a second shell over the shoulder.

## Decision

The earlier name-only search result `keaofronema1-jpg/Humanoidd` was a Minecraft mod and was not the intended project. The project owner subsequently supplied the exact MakeHuman URL, which is reviewed below and provides the specific CC0 shoulder-mass morph used to guide the DDD adaptation. Z-Anatomy and Anatomy3D remain useful secondary anatomy/modeling references, but no assets or code from them are copied.


## Confirmed reference: MakeHuman shoulder-mass morph

**Repository:** [makehumancommunity/makehuman](https://github.com/makehumancommunity/makehuman)
**Reviewed ref:** `master` at `a8bc2d54ff0ac92e78ff71431b1023eda42bf482` (2024-06-26)

The exact source requested by the project owner is a much better match than the earlier repository-name search results. MakeHuman contains a separate "Shoulder muscle mass" control, distinct from its general "Upperarm muscles" control. Its modeling slider definitions expose the separate left and right shoulder controls.

Relevant source assets:
- [Right shoulder muscle increase](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/armslegs/r-upperarm-shoulder-muscle-incr.target)
- [Right shoulder muscle decrease](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/armslegs/r-upperarm-shoulder-muscle-decr.target)
- [Left shoulder muscle increase](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-incr.target)
- [Modifier/slider definitions](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/modifiers/modeling_sliders.json)
- [Base mesh](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/3dobjs/base.obj)

### What the target does

The MakeHuman base mesh has 19,158 vertices and 36,972 triangles. The right-side shoulder-increase target is a sparse morph containing 237 vertex displacement records; the decrease target contains 62. The left increase target likewise contains 237 records. The increase target's displacement vectors project outward along the base mesh vertex normals for all 237 affected vertices.

Measured on the MakeHuman base mesh:
- Mean outward displacement: approximately 0.0547 MakeHuman units.
- Maximum outward displacement: approximately 0.1728 units.
- Base-mesh vertical extent: approximately 16.9455 units.
- Thus the mean and peak displacement are approximately 0.32% and 1.02% of source stature, respectively.

This is a localized change to the existing shoulder surface. It is not a separate deltoid sphere or an extra shell. The separate "Upperarm muscles" target confirms that MakeHuman treats shoulder-cap mass as a distinct shape control from general upper-arm muscularity.

### Topology and licensing implications

MakeHuman target files use sparse vertex indices tied to MakeHuman's own `base.obj` topology. Those indices cannot be applied to DDD's independently generated loft mesh. We therefore do not import those index records into DDD or copy MakeHuman's application code.

MakeHuman's root [LICENSE.md](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/LICENSE.md) explicitly separates AGPL-3.0 application source from CC0 bundled assets, including the base mesh and morph targets. We used the CC0 target as a quantitative shape reference only; no MakeHuman source code or target records are copied into DDD.

### DDD adaptation

DDD retains its connected torso/arm manifold and applies shoulder shaping directly to the existing torso and arm-ring vertices:
- The deltoid crown is centred at `0.20 * LANDMARKS.elbow` (about `0.029 H`), over the proximal humeral head.
- The shoulder loft continues to `0.42 * LANDMARKS.elbow` (about `0.061 H`) and uses 28 rows, giving the cap more room to round into the proximal arm.
- The default deltoid displacement peak is `0.009 H` at `shoulderMuscle: 1`. The control accepts `0..1.5`; zero remains useful for A/B comparison.
- Angular weighting now blends anterior, middle and posterior deltoid lobes into one connected cap. It wraps beyond the purely lateral quadrant rather than forming a narrow side ridge.
- The GLB clavicle root and `shoulder01.L` (lateral AC/acromion) joint are now explicit profile landmarks. They drive the anterior clavicle sweep and lateral acromial roof.
- A broad posterior trapezius field connects the neck base to the acromion; the scapular blade and spine remain shallow surface reliefs.
- Local fairing is reduced so it removes loft noise without washing out the added deltoid volume. Wrist, finger and hand-registration landmarks remain unchanged.

The implementation changes the existing surface only. It introduces no independent shoulder mesh, extra shell or material boundary. Topology, shoulder-mass controls and wrist/digit landmarks are covered by regression assertions in `tools/test-upper-body.mjs`.

This is a geometry-inspired adaptation, not a vertex-for-vertex port of MakeHuman's morph. The default peak remains below the measured 1.02% MakeHuman displacement; the 1.5 control is available for a deliberately fuller silhouette. Final appearance should still be checked in front, lateral and three-quarter studio views.
