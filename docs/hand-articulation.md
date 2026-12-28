# Articulated hand integration

## Design

The upper-body parametric manifold now supplies the trunk, shoulders and forearms. Each forearm ends at a capped wrist section. The previous parametric palm and finger faces are stripped before the final geometry is compacted, so they are not rendered underneath the new hands.

Each hand is a separate signed-distance-field surface adapted from the lace-study reference. A short proximal cuff extends into the parametric forearm and covers the wrist cap. The fit is registered from the wrist plus four landmarks per digit. Five separate nail plates are created for each hand, and the SDF rig deforms the fingers while moving each nail with its distal joint.

The original parametric geometry remains responsible for the arm up to the wrist; the SDF generator owns the visible palm and fingers. The leg and foot generators are unchanged.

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

Run `npm run test:upper-body`, `npm run test:hand-rig`, and `npm run test:sdf-hand`. They validate the capped wrist topology, SDF-only attachment, landmark registration, independent digit motion, nail transforms, finite positions/normals, and exact rest-pose recovery.

## Reference study

The SDF surface and hand deformation source in `sdf-hand.js` and `sdf-hand-rig.js` are adapted from [sleepy-character-lab/research/lace-study](https://github.com/sleepy-zone/sleepy-character-lab/tree/main/research/lace-study), particularly `arm.js` and `hand.js`. The imported files are subject to PolyForm Noncommercial 1.0.0. The required notice and license text/URL are preserved in the root `THIRD_PARTY_NOTICES.md`; commercial use requires separate permission from the licensor.
