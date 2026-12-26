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
- Orthographic front, three-quarter, and full-body camera views.
- Geometry regression tests and browser smoke tests.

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

```sh
npm run check
npm run check:syntax
npm run test:geometry
npm run test:upper-body
npm run test:body-surface
npx playwright install chromium
npm run test:browser
```

The body-surface regression test requires the local data file. The browser smoke test reports a skip when the local data file is absent; it never substitutes a different body.

Generated screenshots and metrics are written beneath `render-output/`, which is ignored by Git.

## Project layout

- `src/fabric/body.js` — public factory and local data loader for the parametric fitting surface.
- `src/fabric/parametric-body.js` — table-driven indexed torso, waist, legs, feet, and bridge geometry.
- `src/fabric/upper-body/` — opt-in trunk, shoulder, arm and hand surface; see `docs/upper-body.md`.
- `src/fabric/geometry.js` — garment surface sampling and legwear geometry.
- `src/fabric/drape.js` — fixed-step cloth solver.
- `src/fabric/hosiery.js` — legwear stretch and repair simulation.
- `src/fabric/studio.js` — material presets, skirt variants, and simulation coordination.
- `src/core/scene.js` — scene, camera, lighting, and fitting material.
- `tools/` — project checks and regression tests.
