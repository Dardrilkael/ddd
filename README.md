# Cloth & Form Studio

A browser-based 3D workspace for procedural mannequin fitting and everyday apparel prototyping. The project focuses on lower-body garment construction, material appearance, cloth draping, and legwear simulation.

The fitting proxy is a deliberately simplified, neutral mannequin. It is not a character portrait or an anatomical reference, and it omits intimate anatomical detail. The interface and defaults are intended for technical garment and material studies.

## Features

- Runtime-generated continuous mannequin surface built from analytic distance fields and marching tetrahedra.
- Procedural pleated, A-line, and straight skirt surfaces.
- Fixed-step cloth draping with pin/drag interaction, wind, gravity, and body contact.
- Adjustable woven material presets.
- Independent legwear panels with stretch, integrity, undo, and repair controls.
- Orthographic front, three-quarter, and full-body camera views.
- Automated geometry and browser smoke tests.

## Requirements

- Node.js 20 or newer.
- npm.
- Chromium for the browser test.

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
npx playwright install chromium
npm run test:browser
```

The browser test writes diagnostic screenshots and metrics beneath `render-output/`. Generated output is ignored by Git.

## Project layout

- `src/fabric/body.js` — neutral procedural fitting proxy and garment attachment rig.
- `src/fabric/geometry.js` — garment surface sampling and legwear geometry.
- `src/fabric/drape.js` — fixed-step cloth solver.
- `src/fabric/hosiery.js` — legwear stretch and repair simulation.
- `src/fabric/studio.js` — garment materials, variants, and simulation coordination.
- `src/core/scene.js` — Three.js scene, camera, lighting, and mannequin material.
- `tools/` — local server and regression tests.

The project keeps the mannequin and garment simulation separate so the geometry can be reused or replaced without coupling the cloth solver to a particular model asset.
