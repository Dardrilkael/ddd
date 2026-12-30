# Whole-body parameterization plan

Branch: `feature/body-parameters`
Base: `feature/textures`

## Goal

Give Cloth & Form Studio one validated, persistent body-shape parameter model that drives the lower-body surface and the separately generated upper body. Preserve the existing measured reference profiles and the default silhouette. Parameters are multipliers around the existing reference (1.0 = unchanged), not replacements for the measured profile data.

## Architectural rules

1. **One parameter contract.** A versioned schema owns defaults, supported ranges, labels, and persistence. Generators receive a normalized immutable parameter object.
2. **Regional generators remain specialized.** The lower-body Hermite profile generator and upper-body loft remain responsible for their anatomy. They consume the same parameter contract; they do not become a monolithic generator.
3. **Shape controls are not simulation controls.** Body dimensions are applied before garment/rest-shape construction. Stiffness, damping, jiggle, and other runtime simulation settings remain independent.
4. **Default is a strict no-op.** Every multiplier defaults to 1.0. The default model must retain its existing vertex positions; tests compare default geometry byte-for-byte where applicable.
5. **Seams are first-class.** The lower-body geometry is parameterized before the bridge and waist cap are generated. The upper body is then attached to the transformed torso seam. Any parameter that moves a shared boundary must be applied consistently to both sides.
6. **No fake live preview.** The first editor workflow saves a parameter set and rebuilds the dependent body, rig, garment, and soft-tissue systems together. It must not scale only the visible skin while leaving garments behind.
7. **Reference data stays immutable.** Never overwrite the local measured `body-surface-data.json` or the reference profile tables. Parameterization is a derived runtime layer.

## Initial parameter set

| Region | Parameters | Intended effect |
|---|---|---|
| Torso | `torsoWidth`, `torsoDepth`, `waistWidth`, `chestWidth`, `chestDepth` | Smooth cross-section changes while preserving the waist attachment ring |
| Pelvis | `pelvisWidth`, `pelvisDepth` | Pelvic/waist surface proportions |
| Legs | `hipWidth`, `thighWidth`, `calfWidth`, `legDepth` | Localized bilateral cross-section changes, fading out at the ankle and bridge boundaries |
| Shoulders and arms | `shoulderWidth`, `armWidth`, `armDepth` | Upper-trunk shoulder envelope and arm cross-section |

All initial controls use a bounded 0.75–1.25 multiplier range. A value of 100% means the current reference shape.

## Implementation phases

### Phase 1 — Contract and safety
- Add the versioned parameter schema, defaults, bounds, normalization, and safe local persistence.
- Add pure tests for defaults, bounds, malformed persisted data, and geometry no-op behavior.
- Record the plan and invariants in this document.

### Phase 2 — Lower-body generator
- Pass normalized parameters through `createBody` into `createParametricBody`.
- Apply row-aware cross-section changes to the existing leg, lower-torso, and pelvis grids.
- Keep ankle and foot joins fixed; build the inner bridge and waist cap from the already parameterized boundary geometry.
- Recompute normals and bounds only for geometries whose parameters differ from 1.0.

### Phase 3 — Upper-body generator
- Pass the same normalized object into `createUpperBodyGeometry`.
- Parameterize the trunk profile and arm radial sections without changing the measured source tables.
- Use the parameterized lower torso seam as the upper-body attachment boundary.
- Add regression tests for seam position, valid normals, and measurable parameter response.

### Phase 4 — Studio controls and persistence
- Add grouped body-shape sliders and percentage readouts.
- Save the selected shape to local storage and apply it with an explicit rebuild action.
- Add a reset-to-reference action and expose the active parameter snapshot on `window.__FABRIC_APP__`.
- Keep body parameters separate from skin appearance and simulation settings.

### Phase 5 — Validation and refinement
- Run project checks, syntax checks, body parameter tests, body geometry tests, upper-body tests, bridge tests, and browser coverage.
- Compare default geometry against the branch baseline.
- Test asymmetric invalid inputs, min/max values, non-finite values, seam continuity, and garment fit after rebuild.
- Measure startup and frame-rate impact; do not add per-frame parameter work.
- Only then consider length/height controls, head/neck/foot controls, presets, JSON import/export, and a unified regional surface framework. Those require corresponding rig, hand, footwear, and garment retargeting rather than an isolated mesh scale.

## Acceptance criteria

- Existing model and reference geometry are unchanged at the default parameter values.
- All supported values are validated and clamped or rejected consistently; corrupt saved data falls back safely to defaults.
- Lower and upper body respond to the same parameter schema.
- Parameter changes do not introduce NaN/Infinity vertices, zero-area triangles, broken periodic normals, or detached waist/bridge/ankle boundaries.
- Garments and soft tissue are rebuilt against the selected body shape.
- No parameter calculations run in the animation loop.
- The plan is updated as phases are completed and any unsupported dimensions are explicitly documented.
