# Articulated hand integration

## Design

DDD already generates a continuous upper-body surface with both arms, palms, thumbs, and four fingers per hand. The integration records each generated digit's loft rows and hinge landmarks in `geometry.userData.bodySurface.landmarks.hands`, then applies a lightweight three-hinge deformation layer to those existing vertices.

The implementation deliberately leaves the palm's shared base loops and the torso/arm mesh topology unchanged. A smooth proximal falloff protects the webbing; smooth blends distribute deformation around the middle and distal joints. Every pose is evaluated from a captured rest position, so repeated posing does not accumulate numerical drift.

## Runtime API

`window.__FABRIC_APP__.handRig.pose(poses)` accepts per-side finger values. Angles are radians and are clamped to a conservative range:

```js
window.__FABRIC_APP__.handRig.pose({
  right: {
    index: {mcp: 0.72, pip: 0.48, dip: 0.28},
    middle: [0.65, 0.42, 0.24],
    thumb: 0.35
  }
});
window.__FABRIC_APP__.handRig.reset();
```

A number applies a decreasing curl to the three joints. An array supplies `[mcp, pip, dip]`; an object supplies named joint angles. Each call defines the complete pose: omitted digits return to their rest pose.

## Validation

Run `npm run test:hand-rig`. The test builds the standalone upper-body geometry and verifies independent digit motion, opposite-hand isolation, finite positions/normals, stable indices, and exact rest-pose recovery.

## Reference study

The deformation concepts were studied from [sleepy-character-lab/research/lace-study](https://github.com/sleepy-zone/sleepy-character-lab/tree/main/research/lace-study), particularly `hand.js` and `hand.test.js`. DDD does not copy source code from that repository; this integration adapts the concepts to DDD's own geometry and landmark data. The reference repository is licensed under PolyForm Noncommercial 1.0.0, which is not imported as a dependency or license for this implementation.
