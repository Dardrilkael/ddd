# Whole-body parameterization plan

Branch: `feature/body-parameters`
Base: `feature/textures`

## Goal

Give Cloth & Form Studio one validated, persistent body-shape parameter model that drives the lower-body surface and the separately generated upper body. Preserve the existing measured reference profiles and the default silhouette. Parameters are multipliers around the existing reference (1.0 = unchanged), not replacements for the measured profile data.

## Architectural rules

1. **One parameter contract.** A versioned schema owns defaults, supported ranges, labels, and persistence. Generators receive a normalized immutable parameter object, and the lower/upper generators share one studio reference frame.
2. **Regional generators remain specialized.** The lower-body Hermite profile generator and upper-body loft remain responsible for their anatomy. They consume the same parameter contract; they do not become a monolithic generator.
3. **Shape controls are not simulation controls.** Body dimensions are applied before garment/rest-shape construction. Stiffness, damping, jiggle, and other runtime simulation settings remain independent.
4. **Default is a strict no-op.** Every multiplier defaults to 1.0. The default model must retain its existing vertex positions; tests compare default geometry byte-for-byte where applicable.
5. **Seams are first-class.** The lower-body geometry is parameterized before the bridge and waist cap are generated. The upper body is then attached to the transformed torso seam. Any parameter that moves a shared boundary must be applied consistently to both sides.
6. **No fake live preview.** The first editor workflow saves a parameter set and rebuilds the dependent body, rig, garment, and soft-tissue systems together. It must not scale only the visible skin while leaving garments behind.
7. **Reference data stays immutable.** Never overwrite the local measured `body-surface-data.json` or the reference profile tables. Parameterization is a derived runtime layer.

## Initial parameter set

| Region | Parameters | Intended effect |
|---|---|---|
| Torso | `torsoWidth`, `torsoDepth`, `abdomenWidth`, `abdomenDepth`, `waistWidth`, `chestWidth`, `chestDepth` | Smooth abdominal and upper-torso cross-section changes while preserving the waist attachment ring |
| Pelvis | `pelvisWidth`, `pelvisDepth` | Pelvic/waist surface proportions |
| Legs | `hipWidth`, `thighWidth`, `calfWidth`, `legDepth` | Localized bilateral cross-section changes, fading out at the ankle and bridge boundaries |
| Shoulders and arms | `shoulderWidth`, `armWidth`, `armDepth` | Upper-trunk shoulder envelope and arm cross-section |
| Head and neck | `neckWidth`, `neckDepth`, `headWidth`, `headDepth`, `headHeight` | Neck cross-section and measured head loft, preserving the neck attachment ring |

All 21 initial controls use a bounded 0.75–1.25 multiplier range. A value of 100% means the current reference shape.

## Implementation phases

### Phase 1 — Contract and safety
- [x] Add the versioned parameter schema, defaults, bounds, normalization, and safe local persistence.
- [x] Add tests for defaults, bounds, malformed persisted data, and geometry no-op behavior.
- [x] Record the plan and invariants in this document.

### Phase 2 — Lower-body generator
- [x] Pass normalized parameters through `createBody` into `createParametricBody`.
- [x] Apply row-aware cross-section changes to the existing leg, lower-torso, and pelvis grids.
- [x] Keep the foot geometry unchanged and fade calf influence in above the ankle/foot transition.
- [x] Match the lower-torso waist influence to the upper torso's normalized-height waist function at the shared seam.
- [x] Centralize the reference floor/stature/source-height offset so both generators cannot drift apart.
- [x] Build the inner bridge and waist cap after the corresponding leg/torso surfaces are parameterized.
- [x] Recompute normals and bounds only for geometries whose parameters differ from 1.0.
- [x] Add a region-specific reference-shape fast path, avoiding geometry scans when that region remains at its default.
- [ ] Validate the actual measured body data, including bridge and garment-fit tests, in the local studio. CI cannot access the uncommitted local profile.
- [x] Add synthetic cross-section tests for lower torso and pelvis morphs; measured-data integration remains pending because the local body profile asset is intentionally not committed.

### Phase 3 — Upper-body generator
- [x] Pass the same normalized object into `createUpperBodyGeometry`.
- [x] Parameterize trunk width/depth, waist, chest, shoulder envelope, and arm radial sections without changing measured source tables.
- [x] Continue to use the parameterized lower torso seam as the upper-body attachment boundary.
- [x] Test the lower and upper generators together with the same non-default parameter snapshot, including seam normals and tangents.
- [x] Add regression tests for seam position, valid normals, and measurable parameter response.
- [x] Keep arm width/depth influence tapered out before the measured wrist rim so the separately generated SDF hand retains its reference attachment profile.
- [x] Validate hand/wrist registration at parameter extremes in CI; the parameter-extreme test verifies the tapered attachment and SDF digit registration (full suite passed in run 52701797144).

### Phase 4 — Studio controls and persistence
- [x] Add grouped body-shape sliders and percentage readouts.
- [x] Save the selected shape to local storage and apply it with an explicit rebuild action.
- [x] Add a reset-to-reference action and expose the active parameter snapshot on `window.__FABRIC_APP__`.
- [x] Add versioned JSON shape export/import with the same validation and bounds as the editor controls.
- [x] Keep body parameters separate from skin appearance and simulation settings.

### Phase 5 — Validation and refinement
- [x] Run the complete CI validation workflow: 29/29 steps passed on code revision `d18d7d6` (run [52703523574](https://github.com/Dardrilkael/ddd/actions/runs/52703523574)).
- [x] Verify default parameter no-op behavior for lower-body regions and exact default upper-body geometry.
- [x] Test bounds, min/max values, null/NaN rejection, unsupported schemas, corrupt persistence, finite positions, unit normals, and non-degenerate triangles.
- [x] Test same-snapshot lower/upper waist continuity, SDF wrist/digit registration at arm extremes, neck boundary continuity, and head width/depth/height response.
- [x] Add shape JSON export/import; imported files are validated before persistence and trigger a full rebuild.
- [x] Add a real-scene browser workflow test for slider editing, draft export, unsupported-schema rejection, import/rebuild, and measured thigh-width response. The harness is syntax-checked in CI; its actual 3D scene path skips when the uncommitted local profile is absent.
- [ ] Compare the complete generated body against the user's actual measured profile and validate bridge/garment fit in the local studio.
- [ ] Measure startup time and frame rate on the user's local PC; no parameter calculations run in the animation loop.
- [ ] Visually inspect the real model at minimum, reference, maximum, and mixed parameter combinations.
- Only then consider overall stature, torso/limb lengths, foot dimensions, expanded user-authored presets, and a fully unified regional surface framework. Those require coordinated rig, hand, footwear, and garment retargeting rather than isolated mesh scaling.

## Acceptance criteria

- Existing model and reference geometry are unchanged at the default parameter values.
- All supported values are validated and clamped or rejected consistently; corrupt saved data falls back safely to defaults.
- Lower and upper body respond to the same parameter schema.
- Parameter changes do not introduce NaN/Infinity vertices, zero-area triangles, broken periodic normals, or detached waist/bridge/ankle/wrist/neck boundaries.
- [x] Add neck width/depth and head width/depth/height while preserving the neck attachment ring.
- Garments and soft tissue are constructed after the parameterized body and upper-body rest geometry. CI validates the construction/test paths; the real measured-profile garment fit still needs local verification.
- No parameter calculations run in the animation loop.
- The plan is updated as phases are completed and any unsupported dimensions are explicitly documented.
