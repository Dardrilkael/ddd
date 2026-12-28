# Multi-Model Anatomy Support

## Status

Architecture and migration plan for `feature/multi-model-anatomy`.

Implemented (milestones 1-4, in part): a registry in `src/fabric/models.js` with `female-base`, table validation, per-model upper-body profiles, and `tools/test-models.mjs`. Lower body and feet already come from each model's body data file.

Not implemented: reference adapters, measurement-level provenance, capability flags, a real second model, and migration of hands, joints and soft skin. Everything below is the intended design.

## Goals

- Support multiple anatomical reference models without duplicating the procedural generators.
- Preserve the current female reference as the compatibility and regression baseline.
- Allow references with different proportions, topology, coordinate systems, and skeletal rigs.
- Make the source and confidence of every anatomical measurement explicit.
- Keep model-specific data separate from shared anatomy, geometry, deformation, and rendering code.

## Core design

Use a pipeline with four layers:

1. **Reference asset** — source mesh, optional skeleton, metadata, and license/attribution.
2. **Model adapter** — imports and normalizes a reference into a common representation.
3. **Anatomical model definition** — landmarks, section profiles, skeleton mapping, measurements, and capability flags.
4. **Shared procedural generators** — upper body, torso, arms, hands, legs, feet, joints, and soft-skin systems consume the definition rather than importing one fixed profile set.

The registry selects a model definition. It should not contain geometry-generation logic.

## Proposed module layout

```text
src/fabric/
  models.js
  model-support/
    model-definition.js
    model-registry.js
    model-validation.js
    coordinate-normalization.js
    measurement-provenance.js
    adapters/
      glb-rigged.js
      mesh-unrigged.js
      guided-landmarks.js
  upper-body/
  ...
```

Keep the existing generator modules in place during the first migration. Introduce the compatibility boundary before moving or rewriting generators.

## Common model definition

A model definition should describe:

- Stable model ID, display name, source asset, source attribution, and license.
- Coordinate convention, units, origin, up axis, forward axis, and normalization transform.
- Global proportions such as stature and major body dimensions, where available.
- Named anatomical landmarks with positions and provenance.
- Cross-section/profile data used by procedural generators.
- Skeleton joint names, hierarchy mapping, bind-pose information, and optional retargeting metadata.
- Capability flags for available regions and supported motion/deformation features.
- Validation results and warnings.

Each measurement must carry provenance and confidence. Use explicit states such as **measured**, **inferred**, **manually supplied**, and **unavailable**. Do not silently synthesize missing measurements or present inferred values as measured.

## Reference adapters

### Rigged GLB

- Read mesh, transforms, skin weights, joints, and bind pose.
- Normalize coordinates and units.
- Map source joints to the studio's canonical anatomical landmarks and joints.
- Extract or fit profiles where the reference geometry supports it.
- Report unmapped joints and uncertain fits.

### Unrigged mesh

- Read mesh topology and transforms.
- Normalize coordinates and units.
- Support automatic landmark/profile estimation only where reliable.
- Allow guided landmark placement and manual correction for ambiguous anatomy.
- Record all inferred or manually supplied values.

### Guided landmarks

- Provide a path for custom meshes or incomplete references.
- Let a user supply landmarks and measurements explicitly.
- Validate consistency and identify missing inputs before generation.

## Generator integration

Generators should accept a model definition (or a typed region-specific view of it), not import a particular model's profile constants.

Migrate incrementally:

1. Upper body and shoulder girdle.
2. Torso and abdomen.
3. Arms, wrists, hands, and fingers.
4. Pelvis and legs.
5. Feet and remaining regions.
6. Shared joints, soft skin, and deformation inputs.

Avoid a broad rewrite. Keep existing public function behavior where practical and add explicit model-definition parameters at the boundary.

## Compatibility and regression requirements

The first implementation must register the existing female reference as `female-base` and preserve its current output.

Before changing generator internals:

- Capture deterministic baseline outputs from the current default path.
- Add a test proving that the compatibility adapter produces equivalent generator inputs.
- Prefer exact vertex/index equality where the same inputs and algorithms are retained.
- Where exact equality is not technically possible, document the reason and use explicit geometric tolerances.
- Run the existing full test suite, including geometry, soft-skin, browser, upper-body, joints, hand rig/motion, and SDF-hand tests.
- Keep the default selection unchanged until the new registry path is verified.

## Validation

Validation should cover:

- Coordinate handedness, scale, units, and orientation.
- Required landmark presence and anatomical ordering.
- Profile continuity and plausible section dimensions.
- Mesh topology, degeneracies, normals, and self-intersections where supported.
- Skeleton mapping completeness and hierarchy consistency.
- Joint range and deformation stability.
- Region capability consistency.
- Provenance completeness for every generated measurement.

Validation must distinguish hard errors from warnings and uncertain estimates.

## UI and model selection

The model selector should list registered models and their capabilities. A model should only enable features for which its definition provides sufficient data. Show missing or inferred inputs clearly rather than silently substituting the default model's data.

## Implementation milestones

1. Add the common definition, registry, validation, and provenance types.
2. Register the existing female reference as `female-base` through a compatibility adapter.
3. Inject model profiles into the upper-body generator without changing its output.
4. Add equivalence and regression tests.
5. Migrate the remaining anatomical generators region by region.
6. Add a second reference model and validate that it uses the same generator path.
7. Add guided landmark correction and progressively improve automatic extraction.
8. Add model selection and capability reporting to the UI.

## Acceptance criteria

- The existing default model remains visually and numerically compatible.
- A second model can be registered without adding model-specific branches to shared generators.
- Unsupported or missing measurements are visible and never silently treated as measured.
- Coordinate normalization and skeleton mapping are explicit and testable.
- The full existing test suite passes after each migration milestone.
- Model assets include documented source and licensing information.
