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

There is no safe, directly reusable shoulder generator in the literal `Humanoidd` result. The most actionable material is the anatomical layering reference from Z-Anatomy and the muscle-volume/Geometry-Nodes workflow described by Anatomy3D. Use these as design references only for now; independently implement the shoulder deformation in DDD's existing manifold loft.

Before coding, confirm the exact intended Humanoid repository URL. If it is one of the repositories above, this review already distinguishes what it contributes; if it is another project, inspect that specific repository and its branches before adapting anything.
