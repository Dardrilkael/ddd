# Cloth & Form Studio

A browser-based 3D workspace for garment construction, material development, cloth draping, and legwear simulation.

The fitting surface is generated at runtime from table-driven parametric profiles. It is a continuous, non-posed apparel fitting model, not a character portrait or a rendered scene asset.

## Features

- Parametric torso, waist, leg, foot, and inner-thigh surfaces with indexed geometry.
- Shared attachment boundaries and seam-normal matching between adjacent body surfaces.
- Procedural pleated, A-line, and straight skirt surfaces.
- Fixed-step cloth draping with pin/drag interaction, wind, gravity, and body contact.
- Adjustable woven material presets.
- Independent legwear panels with stretch, integrity, undo, and repair controls.
- Soft-body skin: press and drag the fitting surface to knead it. Every body part has its own elasticity, stiffness and bounce, so soft tissue jiggles after a touch while firm tissue barely moves; a firmness control shifts all parts together, and legwear and skirt contact load the tissue too.
- Orthographic front, three-quarter, and full-body camera views.
- Geometry regression tests and browser smoke tests.
- SDF-based anatomical hands with palm anatomy, finger webbing, separate nail plates and independent finger articulation; the existing parametric legs and forearms remain intact.
- Procedural hand gestures with independent left/right control, per-finger articulation, wrist response, and a normalized fabric-contact input.

## Requirements

- Node.js 20 or newer.
- npm.
- Chromium for the browser test.

## Local body data

The runtime expects `body-surface-data.json` in the repository root. This is a local data asset and is intentionally excluded from Git. Place the supplied file there before starting the 3D workspace.

The model generator remains in source control; the profile tables and binary surface arrays are kept separate from the public source tree.

## Run locally

```sh
npm install
npm start
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080).

The page loads Three.js through an import map, so the browser needs internet access.

## Validate

Run the data-free geometry, posing, shoulder and hand-reach regressions:

```sh
npm ci
npm run check
npm run check:syntax
npm run test:geometry
npm run test:soft-skin
npm run test:upper-body
npm run test:hand-rig
npm run test:sdf-hand
npm run test:joints
npm run test:hand-reach
# Require the real local body data instead of allowing a skip:
npm run test:hand-reach:real
npm run test:shoulder-girdle
npm run test:hand-motion
npm run test:deformation-audit
```

Or run the full local suite with `npm test`. The deterministic hand-reach test always checks the generated upper body, shoulder rig and SDF hands against a synthetic torso, and automatically adds a second pass against the production `body-surface-data.json` torso when that local file exists. The real-data pass uses the actual `navelHeight` and `lowerAbdomenY` from the body-data configuration to locate the belly target, plus the generated upper-body chest surface. It writes `render-output/hand-reach-report.json` for the synthetic baseline and `render-output/hand-reach-real-report.json` for the real torso, including best poses and fingertip/target coordinates even on failure. The real-data report also records the signed nearest-vertex-normal offset at each best fingertip pose as a local penetration estimate; this is not a full hand-mesh collision test. CI does not contain the private local body data, so it runs the synthetic baseline unless the data is supplied to that runner.

The browser smoke test needs Chromium and reports a skip when the local `body-surface-data.json` file is absent; it never substitutes a different body. Install and run it with `npx playwright install chromium` and `npm run test:browser`. The body-surface regression also requires that local data file.

GitHub Actions runs the data-free regression suite on every branch push and pull request. It uploads `render-output/` as the `cloth-form-studio-diagnostics` artifact, including the hand-reach JSON report when that regression fails.

Generated screenshots and metrics are written beneath `render-output/`, which is ignored by Git.

## Soft-body skin

`src/fabric/soft-skin.js` gives every vertex of the fitting surface a displacement and a velocity. A press (a fingertip, or the contact of a garment) sets a target: a rounded dent with a slightly raised rim, sized by the elasticity of the tissue under it. Neighbouring vertices are coupled across mesh edges and across the seams between body meshes, so a dent spreads smoothly instead of tearing a seam; a shape-memory spring pulls the tissue back to the fitting shape. Vertices sleep at rest, so untouched skin costs nothing. Because positions are only ever written as rest shape plus displacement, a settled skin is identical to the rigid fitting surface.

Each body part has its own tissue, listed in `SKIN_TISSUE` as three scales from 0 to 1: `elasticity` (how far and how widely a part yields), `stiffness` (how hard it pushes back) and `bounce` (how long it keeps wobbling once let go). The abdomen, bust, hips and thighs are soft and bouncy; the waist, back and calves are firmer; the chest, knees, ankles and feet barely move. Every vertex is assigned to a part from its height and from whether it faces the front, a side or the back. Knee and ankle heights come from the rig passed to `createSoftSkin`, and are estimated from the lowest skin point without one; foot assets are always foot tissue. The scales are blended across a few edges where two parts meet, so a press on the border between the abdomen and a thigh shows no crease.

Released tissue springs back past its rest shape and rings out: at the default firmness the abdomen dents about two centimetres, rebounds by about a fifth of that and keeps moving for roughly a second, while a knee settles within a fraction of a second. Tissue resists being stretched back out far more firmly than it resists being pushed in, so a rebound stays shorter than the dent that caused it.

The Skin firmness slider in the Materials panel moves every part together: firmer skin dents less and comes to rest sooner, and the differences between parts remain. The default of 55 leaves every part exactly as listed in `SKIN_TISSUE`. To tune a single part in code, call `setTissue` on the skin, for example `window.__FABRIC_APP__.softSkin.setTissue('thigh', {elasticity: 0.7, bounce: 0.6})`; scales that are not listed keep their values.


## Future direction: biomechanics-informed calibration

A useful next step is to use [evolved-bra](https://github.com/Yu-muimi/evolved-bra) as an **offline biomechanics reference**, not as a replacement for DDD's real-time solver. Its finite-element model accounts for internal tissue materials, inertia, nonlinear resistance and garment contact; DDD currently approximates these effects with region-specific damped springs and surface loads.

A practical path for DDD:

1. Build repeatable reference scenarios (rest, drop/rebound, walk, run and jump) and record tissue displacement over time.
2. Compare DDD's response by region—especially natural frequency, damping, peak displacement and recovery time—with reference trajectories and published measurements.
3. Tune the existing `TISSUE_DYNAMICS` and `SKIN_TISSUE` parameters from those comparisons, then consider bounded nonlinear stiffening and more consistent garment-to-skin force transfer.
4. Keep the expensive FEM work offline; retain DDD's fixed-step, real-time spring/particle layers for interactive use.

This is a research direction, **not an implemented FEM feature**. Values from another model should not be copied directly: geometry, units, boundary conditions and solver behavior differ. The goal is to calibrate DDD's simpler model against measured or higher-fidelity behavior.


## Project layout

- `src/fabric/body.js` — public factory and local data loader for the parametric fitting surface.
- `src/fabric/parametric-body.js` — table-driven indexed torso, waist, legs, feet, and bridge geometry.
- `src/fabric/geometry.js` — garment surface sampling and legwear geometry.
- `src/fabric/drape.js` — fixed-step cloth solver.
- `src/fabric/hosiery.js` — legwear stretch and repair simulation.
- `src/fabric/soft-skin.js` — soft-body layer for the fitting surface.
- `src/fabric/studio.js` — material presets, skirt variants, and simulation coordination.
- `src/core/scene.js` — scene, camera, lighting, and fitting material.
- `tools/` — project checks and regression tests.

## Articulated hands

The upper-body generator keeps the trunk, shoulders and forearms in its parametric manifold. Each forearm ends at a capped wrist section. The old parametric palm and finger surfaces are discarded, and the reference SDF hand is fitted to DDD's wrist and finger landmarks. Its short forearm cuff overlaps the wrist cap, so the SDF mesh is the only rendered palm/finger surface.

After the studio starts, the rig is available as `window.__FABRIC_APP__.handRig`. Angles are in radians:

```js
window.__FABRIC_APP__.handRig.pose({
  right: {
    index: {mcp: 0.72, pip: 0.48, dip: 0.28},
    middle: [0.65, 0.42, 0.24],
    thumb: {mcp: 0.35, pip: 0.25, dip: 0.12},
    wrist: {roll: 0.08, flex: 0.04}
  },
  left: {
    ring: {mcp: 0.55, pip: 0.36, dip: 0.18}
  }
});
window.__FABRIC_APP__.handRig.reset();
```

A number applies a decreasing curl to all three joints. An array supplies `[mcp, pip, dip]`; an object supplies named joint angles. Wrist roll and flex are optional. Omitted fingers return to their rest pose on each call. Nail plates follow the distal finger joints.

The surface generator and deformation code in `src/fabric/upper-body/sdf-hand.js` and `sdf-hand-rig.js` are adapted from [sleepy-character-lab/research/lace-study](https://github.com/sleepy-zone/sleepy-character-lab/tree/main/research/lace-study). Those files are subject to the PolyForm Noncommercial 1.0.0 license; the required notice and license URL are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Commercial use of those derived files requires separate permission from the licensor.

## Procedural hand movement

`src/fabric/hand-motion.js` is DDD's own motion layer above the existing hand mesh rig. It separates gesture targets, per-side state, normalized contact input, and time-stepped joint output. Gesture transitions use a fixed 120 Hz update so the response stays consistent across common render rates; the index, middle, ring, little finger and thumb each keep independent three-joint targets. Wrist roll and flex are coordinated separately.

The **Hand articulation** panel provides Relaxed, Fist, Point, Pinch and Open wave presets, individual finger curl sliders, and wrist controls. The **Wave** body animation also sets an open hand pose. The controller is available as `window.__FABRIC_APP__.handMotion`:

```js
const hands = window.__FABRIC_APP__.handMotion;
hands.setGesture('right', 'pinch');
hands.setFinger('left', 'thumb', {mcp: 0.62, pip: 0.43, dip: 0.24});
hands.setWrist('right', {roll: 0.08, flex: 0.04});
```

A garment/contact system can provide a normalized directional load without knowing the mesh rig:

```js
hands.setContact('right', {strength: 0.65, across: 0.4, twist: 0.2});
// When the external contact ends:
hands.releaseContact('right');
```

`strength` is 0..1; `across` runs from the thumb side (-1) to the little-finger side (+1); `twist` is a signed wrist response. This is an input boundary for a future sleeve/upper-body garment solver, not a claim that the current skirt and legwear solvers already exert forces on the hands. The current UI's gesture controller can be exercised independently, and its fixed-step behavior is covered by `npm run test:hand-motion`.

The controller is an independent DDD implementation; it does not import the reference project's hand-motion controller. The separately documented SDF hand surface and skin-binding modules remain adapted third-party files and retain their existing PolyForm Noncommercial notice. This distinction does not change the license obligations for those geometry/deformation files.

## Joints

Use **Walk**, **Wave** or the sliders under **Joints** to pose the spine, shoulders, elbows, wrists, hips, knees and ankles (`src/fabric/joints.js`). Turn on **Skeleton** to see the wrist-linked MCP, PIP and DIP joints and phalanx segments for the index, middle, ring and little fingers; the thumb is labeled CMC, MCP and IP. These markers use the hand rig's own deformation matrices, so they follow individual finger gestures as well as whole-arm poses. The skirt and legwear are simulated on the fitting pose only, so they are hidden until **Reset pose**.

## Contact

`src/fabric/contact.js` corrects the posed surface after bones, muscles and soft tissue. The skin simulation itself works in the rest pose and cannot see the floor or the other limbs.

- **Floor.** Lying down, the body rests on its firm parts: softer tissue may sink by a few millimetres to about two centimetres (more at the breast) before it carries weight, and is then flattened, spreading a little sideways. Hands are rigid and are lifted instead.
- **Joints.** Inside a bent knee, elbow or hip the two sides meet on the plane halfway between them.
- **Other limbs.** Shallow overlaps, such as an arm against the chest, are found by proximity and shared equally. Very deep crossings are left alone.

It is a geometric correction, not a simulation: volume is not conserved exactly and there is no friction. Poses that need it are posed on the processor even when **GPU pose** is on. **Body contact** under Joints switches it off for comparison, and `npm run test:contact` checks it without body data.
