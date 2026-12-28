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

## Implemented first pass

1. The shoulder loft now ends at 36% of the measured shoulder-to-elbow length (`0.36 * LANDMARKS.elbow`) rather than a fixed 0.078 H. For the current profile this is approximately 0.0527 H.
2. The deltoid crown is placed at 17% of the upper-arm length. Its Gaussian falloff is narrower and its peak is reduced from 0.008 H to 0.006 H. The current default `shoulderMuscle` control remains 0.65.
3. The topology is unchanged. The same torso opening, arm axis, shoulder origin, elbow, wrist and SDF hand registration are retained.
4. `tools/measure-reference.mjs` now attempts additional upper-arm sections at 8%, 12%, 16% and 20% of the upper-arm length. It retains only sections that yield a stable contour; the results are written into the existing `ARM` profile table. This lets the shoulder-root taper be measured with the same method as the rest of the arm instead of hand-authoring another bulge.
5. `tools/test-upper-body.mjs` checks the shoulder cap and deltoid stations, the reduced surface-offset bound, topology, and unchanged distal registration.

## Remaining validation

The uploaded reference has now been sampled and the 8%, 12% and 16% stations have been added to `profiles.js`. The raw binary itself is documented but still needs to be added to the Git branch from the local checkout using `tools/add-shoulder-reference.ps1`; the GitHub integration used here cannot stream the 4.5 MB binary as a file upload. After the raw file is committed, rerun the measurement command in `reference-materials/README.md` and compare the printed samples with the committed table.

Then run `npm run test:upper-body`, `npm run test:joints` and `npm test`, followed by front, side and rear visual checks in a neutral A-pose and at 45/90 degrees. Do not narrow `shoulderJointX` or alter the clavicle/scapula motion until those checks show that the remaining excess is actually skeletal breadth rather than the surface cap.

## References

- [MakeHuman base mesh](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/3dobjs/base.obj)
- [MakeHuman default rig](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/rigs/default.mhskel)
- [MakeHuman shoulder muscle decrease target](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-decr.target)
- [MakeHuman shoulder muscle increase target](https://github.com/makehumancommunity/makehuman/blob/master/makehuman/data/targets/armslegs/l-upperarm-shoulder-muscle-incr.target)
- [MakeHuman asset license](https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.md)
