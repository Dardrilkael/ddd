# Reference-calibrated procedural external anatomy

## Integration approach

This is an add-on to DDD's table-driven fitting surface. It does not replace or edit the body mesh. It creates nine separate meshes: mons pubis, left and right labia majora, left and right labia minora, clitoral hood, clitoris, urethral meatus, and vaginal opening.

Each component has its own exported generator and parametric envelope. Samples are ray-projected onto the current DDD anterior skin and the resulting raised or recessed shape is built in DDD coordinates. The FBX control points, faces, UVs, normals, and blend-shape arrays are not loaded by the application. The original FBX is not committed.

## FBX analysis

The source is a binary FBX 7400 file exported by Blender's FBX IO 2.79. Its G3F body contains 22,008 control points and 86,224 polygon-vertex indices. The body transform is -90 degrees about X with a 100x object scale; measurements were evaluated in centimetres at a 180 cm reference stature.

The genital Geometry nodes are sparse shape targets, not standalone submeshes. Their Indexes reference control points on the base body and Vertices carry the associated shape displacement. The analysis follows the BlendShapeChannel connections and measures the associated base points. For the reported region bounds, unrelated points are filtered with a central pelvic window (|X| < 8 cm, height 83–98 cm, anterior depth -2–13 cm) and displacements below 0.01 cm are excluded.

| Generated part | FBX active-point envelope (X / height, cm) | Shape targets |
|---|---:|---|
| Mons pubis | X -1.88…1.88; height 88.86…93.45 | PBMGensMonsPubisAdjustment |
| Labia majora (pair) | X -1.68…1.68; height 88.57…89.49 | PBMGensLabiaMajoraSize, Shape1, pull targets |
| Labia minora (pair) | X -0.60…0.65; height 88.46…89.09 | PBMGensLabiaMinoraSize, Shape1/2/3, thickness and pull targets |
| Clitoral hood | X -0.58…0.58; height 88.63…90.28 | PBMGensClitoralHoodSize, depth and length |
| Clitoris | X -0.11…0.11; height 88.91…89.04 | PBMGensGlansClitorisSize, expose target |
| Urethral meatus | X -0.09…0.12; height 89.08…89.45 | PBMGensUrethraOpen, PBMGensUrethraDepth |
| Vaginal opening | X -0.32…0.31; height 88.85…89.47 | PBMGensVaginaOpeningPosition, PBMGensOpen, PBMGensClosure |

These are active target-region bounds, not a claim that every point in a bound is a separate surface. Morph displacement amplitudes also inform each generated profile's depth scale. Measured target maxima include about 0.266 cm for mons adjustment, 0.197 cm for a major-labia shape, 0.692 cm for a minora shape, 0.703 cm for hood depth, and 0.079 cm for glans size.

## Alignment and runtime fitting

The 180 cm source stature is normalized to BODY_REFERENCE_FRAME.stature (7.68 DDD units). The lower Z bound of DDD's existing bridge geometry supplies the local fork anchor. The 86.6 cm source fork height is an alignment estimate, not a copied FBX coordinate. Each sample is projected against the DDD body surface, so the generated part follows DDD's actual front/back depth and surface normal instead of reusing the reference model's coordinates.

The body factory exposes the result as body.vulvarAnatomy. From the browser console, use window.__FABRIC_APP__.body.vulvarAnatomy.setVisible(false) to hide it, or pass true to show it. The parts are not added to body.meshes, preserving the existing garment and soft-skin rest-mesh selection.

## Validation and limitation

npm run test:vulvar-anatomy checks that nine parts are separate, indexed, finite, surface-projected, left/right placed, and support visibility/disposal. npm run check:syntax includes the new module and test. npm test includes the regression.

This is a measurement-driven procedural reconstruction, not a vertex-identical clone. DDD's body differs from the FBX source; a final visual comparison in the running studio remains necessary to fine-tune profile strengths and offsets. Each generator accepts overrides so this calibration can be performed per part without altering the base body.
