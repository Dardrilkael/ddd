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

## Implemented shoulder iterations

1. The shoulder loft ends at 42% of the measured shoulder-to-elbow length (`0.42 * LANDMARKS.elbow`), approximately 0.061 H, with 28 loft rows.
2. The deltoid crown is centred at 20% of the upper-arm length. Its default peak is 0.009 H with `shoulderMuscle: 1`; the control remains bounded to 0..1.5.
3. The radial deltoid field blends anterior, middle and posterior lobes over a wider angular envelope. Local fairing is reduced to retain the rounded cap.
4. The reference-measurement tool now exports the clavicle root and lateral `shoulder01.L` joint as profile landmarks. The clavicle sweep is interpolated between these landmarks; a separate lateral acromial field and posterior neck-to-acromion trapezius field keep all surfaces continuous.
5. The original torso opening, arm axis, shoulder origin, elbow, wrist and SDF hand registration remain unchanged. `tools/test-upper-body.mjs` checks the enlarged cap, measured girdle landmark ordering, manifold topology and unchanged distal registration.

## Remaining validation

The GLB is stored in `reference-materials/female-base-mesh-base_female.glb`. Regenerate its profiles with `node tools/measure-reference.mjs reference-materials/female-base-mesh-base_female.glb`; the script now includes the clavicle and AC/acromion landmarks as well as the denser proximal-arm and head profiles.

The structural tests cover the new shoulder form and multiple dependent systems. Visual inspection remains important: compare front, side, rear and three-quarter views in the neutral pose and at 45/90 degrees, checking that the deltoid cap reads as a continuous shoulder rather than a separate bump and that the trapezius/clavicle contours do not create ridges.

## References

- [MakeHuman base mesh](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/3dobjs/base.obj)
- [MakeHuman default rig](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/rigs/default.mhskel)
- [MakeHuman shoulder muscle decrease target](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-decr.target)
- [MakeHuman shoulder muscle increase target](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-incr.target)
- [MakeHuman asset license](https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.md)
