# Reference-calibrated procedural external anatomy

## Construction

The reference FBX is not loaded by the application. Its sparse shape Geometry nodes are used as a measurement source. DDD creates nine new meshes procedurally: mons pubis, paired labia majora, paired labia minora, clitoral hood, clitoris, urethral meatus, and vaginal opening.

Each mesh is generated as a closed radial surface patch, not a collapsed rectangular grid. It is projected onto the DDD skin along the anterior direction, with a curved radial profile and a closed back/rim. The two sides use mirrored winding. Failed ray samples are interpolated only locally; an entire failed row is never collapsed to one anchor point.

The generated parts are not added to body.meshes and do not alter body.geometry, legMeshes or bridgeMesh. The XPBD and garment systems therefore continue to use DDD's original body surfaces.

## FBX analysis

The source is a binary FBX 7400 file exported by Blender's FBX IO 2.79. The base Genesis 3 Female mesh contains 22,008 control points and 86,224 polygon-vertex indices. Its model transform is a -90 degree X rotation and 100x uniform scale. Measurements below use the model-space result in centimetres: X is lateral, Y is height, and Z is front/back depth.

The shape Geometry nodes are sparse blend-shape deltas. Their Indexes select points on the G3F base mesh; their Vertices arrays are displacement vectors, not a replacement mesh. The measurements below report the base-point envelopes selected by each target and the largest displacement-vector magnitude after the FBX transform. Bounds are filtered to the pelvic window (|X| < 15 cm, height 75–104 cm, |depth| < 18 cm).

| Generator | Active base-point envelope (cm) | Relevant target(s) and peak displacement |
|---|---|---|
| Mons pubis | X -3.48…3.48; height 88.76…93.63 | PBMGensMonsPubisAdjustment: 0.266 cm |
| Labia majora, pair | X -1.92…1.92; height 88.46…89.88 | PBMGensLabiaMajoraSize: 0.145 cm; Shape1/2: 0.197 cm |
| Labia minora, pair | X -0.66…0.73; height 88.42…89.29 | Size: 0.378 cm; Shape1: 0.651 cm; Shape2: 0.692 cm; Shape3: 0.571 cm |
| Clitoral hood | X -0.92…0.88; height 88.42…90.34 | HoodDepth: 0.703 cm; HoodLength: 0.717 cm |
| Clitoris | X -0.15…0.15; height 88.85…89.07 | GlansClitorisSize: 0.079 cm; GlansClitorisExpose: 0.145 cm |
| Urethral meatus | X -0.66…0.27; height 88.97…89.45 | UrethraOpen: 0.149 cm; UrethraDepth: 1.190 cm |
| Vaginal opening | X -0.92…1.40; height 88.79…89.75 | VaginaOpeningPosition: 0.442 cm; Closure: 0.572 cm |

Several targets such as PBMGensOpen/Open1 and the labia pull controls affect a wider surrounding region. They inform the envelope and placement; they are not treated as separate surface objects. The peak values are maximum control-point displacements, not all-purpose thickness values.

## DDD alignment

The FBX's 180 cm reference stature is normalized to BODY_REFERENCE_FRAME.stature (7.68 DDD units). The local crotch fork is anchored to the existing DDD bridge geometry's lower height bound. Each sample is projected onto the actual DDD anterior surface, so depth and curvature follow the current body rather than the FBX's absolute coordinates.

The runtime API is body.vulvarAnatomy. Its nine generated meshes can be hidden with window.__FABRIC_APP__.body.vulvarAnatomy.setVisible(false). The original FBX is not committed.

## Validation

npm run test:vulvar-anatomy checks independent closed radial meshes, finite positions, non-degenerate triangles, bilateral placement, projection coverage, visibility, and disposal. npm run check:syntax includes the generator and test. The repository CI runs the anatomy regression before the existing geometry and simulation tests.

This is a procedural reconstruction from measured point envelopes and morph magnitudes, not a vertex-identical clone. Fine shape matching still requires the generated body to be rendered side by side with the source reference at the same camera and pose.


## Pubic-midline raycast coverage

The mons region spans both anterior medial leg surfaces and the narrow gap between them. When DDD's evaluator is present, the entire mons surface is generated from `surface(u, v, side)` at the same normalized source height. It inverts the medial-side X coordinate and interpolates between the two medial boundary curves only inside the actual gap. This avoids mixing raycast and parametric sources across the broad mons surface, avoids using the waist seam patch for a lower-body region, and does not smear arbitrary nearest ray hits across the gap. If the evaluator is unavailable, the generator falls back to ordinary skin raycasts.

The regression creates two separate front-surface halves with a central gap and verifies that mons samples are completed by the parametric anterior surface evaluator, while samples on both real surface halves continue to come from raycasts.
