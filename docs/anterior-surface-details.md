# Anterior surface detail generator

This note describes the optional procedural detail layer used by the lower-body surface.

## Overview

The application builds nine independent, low-profile surface meshes from the supplied body surface and its measurement envelope. They are attached to the generated body at runtime; the source measurement asset is not loaded by the application.

The parts are named in the runtime as a central frontal pad, paired outer medial folds, paired inner medial folds, an upper medial cap, a central detail, a lower central marker, and a lower central recess. These labels describe mesh placement and construction only.

## Construction

Each part is generated as a closed radial surface. Its profile is sampled in the body reference frame, projected onto the anterior surface where coverage is available, and completed with the parametric surface evaluator where the source mesh contains a topological gap. Independent meshes keep the parts separately selectable, visible, and disposable.

The generated geometry records projection coverage and fallback counts in `userData.procedural`. The implementation rejects invalid positions and degenerate triangles before adding a part to the body group.

## Runtime

The runtime API is `body.anteriorSurfaceDetails`. Its meshes can be hidden with:

```js
window.__FABRIC_APP__?.body?.anteriorSurfaceDetails?.setVisible(false);
```

The parts are owned by the body instance and are disposed with it.

## Validation

Run `npm run test:anterior-surface-details`. The regression checks independent closed surfaces, finite positions, non-degenerate triangles, bilateral placement, projection coverage, visibility, and disposal. The syntax and project-structure checks include the generator and regression test.
