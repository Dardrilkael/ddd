import {bindHand as bindSdfHand} from './upper-body/sdf-hand-rig.js';

const DIGITS = ['index', 'middle', 'ring', 'little', 'thumb'];

function readAngles(value) {
  if (typeof value === 'number') return [value, value * 0.72, value * 0.48];
  if (Array.isArray(value)) return [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0];
  return [value?.mcp ?? 0, value?.pip ?? 0, value?.dip ?? 0];
}

/**
 * Controls only the separately attached SDF hands. The parametric upper-body
 * mesh now ends at capped wrist sections and contains no duplicate palm/finger
 * surfaces, so there is intentionally no legacy digit deformation pass here.
 */
export function createHandRig({geometry, hands = []}) {
  if (!geometry?.isBufferGeometry) throw new TypeError('createHandRig requires an upper-body BufferGeometry.');
  const landmarks = geometry.userData?.bodySurface?.landmarks;
  if (!Array.isArray(landmarks?.digits) || landmarks.digits.length !== 5
      || landmarks.handGeometry !== 'separate-sdf') {
    throw new Error('Upper-body geometry must expose five SDF hand registration landmarks.');
  }
  if (!Array.isArray(hands) || hands.length !== 2
      || new Set(hands.map(hand => hand.side)).size !== 2
      || !hands.some(hand => hand.side === 'right')
      || !hands.some(hand => hand.side === 'left')) {
    throw new Error('createHandRig requires one SDF hand for each side.');
  }
  for (const hand of hands) {
    if (!hand.geometry?.isBufferGeometry || !Array.isArray(hand.plates) || hand.plates.length !== 5) {
      throw new Error('Invalid SDF hand geometry or nail plates for ' + hand.side + '.');
    }
  }

  const sdfRigs = hands.map(hand => ({
    side: hand.side,
    rig: bindSdfHand(hand.geometry, hand.plates)
  }));

  function pose(poses = {}) {
    for (const {side, rig} of sdfRigs) {
      const sidePose = poses[side] ?? {};
      const values = new Float64Array(7);
      const middle = new Float64Array(5);
      const tips = new Float64Array(5);
      for (let i = 0; i < DIGITS.length; i++) {
        const angles = readAngles(sidePose[DIGITS[i]]);
        values[i] = Number(angles[0]) || 0;
        middle[i] = Number(angles[1]) || 0;
        tips[i] = Number(angles[2]) || 0;
      }
      const wrist = sidePose.wrist ?? {};
      values[5] = Number(wrist.roll ?? 0) || 0;
      values[6] = Number(wrist.flex ?? 0) || 0;
      rig.pose(values, middle, tips);
    }
    return geometry;
  }

  function reset() {
    for (const {rig} of sdfRigs) {
      rig.pose(new Float64Array(7), new Float64Array(5), new Float64Array(5));
    }
    return geometry;
  }

  function jointPositions() {
    return Object.fromEntries(sdfRigs.map(({side, rig}) => {
      const points = rig.jointPositions();
      return [side, Object.fromEntries(DIGITS.map((name, index) => [name, points[index]]))];
    }));
  }

  return {
    pose,
    reset,
    jointPositions,
    get digits() {
      return sdfRigs.flatMap(({side}) => DIGITS.map(name => ({side, name})));
    }
  };
}
