/**
 * DDD hand-motion controller.
 *
 * Gesture intent, contact input and rendered joint angles are kept separate:
 * callers can drive a hand from UI controls, animation clips or a future
 * sleeve/contact solver without knowing how the mesh is deformed.
 */
const SIDES = ['left', 'right'];
const DIGITS = ['index', 'middle', 'ring', 'little', 'thumb'];
const TICK = 1 / 120;
const MAX_FRAME = 0.1;
const CURL_MIN = -0.24;
const CURL_MAX = 1.36;
const FINGER_SPREAD = [-0.72, -0.28, 0.18, 0.69, -0.96];
const JOINT_GAIN = [1, 0.78, 0.62];
const JOINT_RESPONSE = [0.052, 0.076, 0.098];

const GESTURES = Object.freeze({
  relaxed: Object.freeze([
    [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]
  ]),
  fist: Object.freeze([
    [1.12, 0.98, 0.79], [1.20, 1.08, 0.89], [1.18, 1.06, 0.87],
    [1.03, 0.93, 0.75], [0.91, 0.75, 0.63]
  ]),
  point: Object.freeze([
    [0.02, 0.01, 0], [1.08, 0.98, 0.82], [1.10, 1.00, 0.84],
    [0.96, 0.88, 0.72], [0.72, 0.65, 0.53]
  ]),
  pinch: Object.freeze([
    [0.88, 0.78, 0.65], [0.12, 0.08, 0.04], [0.08, 0.05, 0.02],
    [0.06, 0.04, 0.02], [0.96, 0.82, 0.68]
  ]),
  wave: Object.freeze([
    [0.18, 0.12, 0.07], [0.08, 0.05, 0.02], [0.02, 0.01, 0],
    [0.16, 0.11, 0.06], [0.04, 0.02, 0.01]
  ])
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const approach = (current, target, seconds, dt) => {
  if (Math.abs(target - current) < 1e-6) return target;
  return current + (target - current) * (1 - Math.exp(-dt / seconds));
};

function readJointAngles(value) {
  if (typeof value === 'number') return [value, value * 0.78, value * 0.56].map(v => clamp(v, CURL_MIN, CURL_MAX));
  if (Array.isArray(value)) return [0, 1, 2].map(i => clamp(finite(value[i]), CURL_MIN, CURL_MAX));
  return [
    clamp(finite(value?.mcp), CURL_MIN, CURL_MAX),
    clamp(finite(value?.pip), CURL_MIN, CURL_MAX),
    clamp(finite(value?.dip), CURL_MIN, CURL_MAX)
  ];
}

function createSideState() {
  return {
    gesture: 'relaxed',
    phase: 0,
    base: GESTURES.relaxed.map(joints => joints.slice()),
    current: GESTURES.relaxed.map(joints => joints.slice()),
    wristBase: {roll: 0, flex: 0},
    wristCurrent: {roll: 0, flex: 0},
    contact: {strength: 0, targetStrength: 0, across: 0, targetAcross: 0, twist: 0, targetTwist: 0}
  };
}

/**
 * Create a procedural controller around the existing mesh rig's public pose API.
 * Contact is a normalized signal (strength 0..1, across -1..1), not a mesh or
 * solver dependency. A cloth solver can send it; direct controls can ignore it.
 */
export function createHandMotionController(handRig) {
  if (!handRig || typeof handRig.pose !== 'function') {
    throw new TypeError('createHandMotionController requires a hand rig with pose().');
  }

  const state = {left: createSideState(), right: createSideState()};
  let accumulator = 0;
  let changed = false;

  function eachSide(side, callback) {
    const sides = side === 'both' ? SIDES : [side];
    if (sides.some(value => !SIDES.includes(value))) throw new RangeError('Hand side must be left, right or both.');
    for (const value of sides) callback(value, state[value]);
  }

  function setGesture(side, name) {
    const preset = GESTURES[name];
    if (!preset) throw new RangeError('Unknown hand gesture: ' + name);
    eachSide(side, (key, hand) => {
      hand.gesture = name;
      hand.phase = 0;
      hand.base = preset.map(joints => joints.slice());
      hand.wristBase = {roll: name === 'wave' ? 0.08 : 0, flex: name === 'wave' ? 0.10 : 0};
      changed = true;
    });
    return controller;
  }

  function setFinger(side, digit, value) {
    const index = DIGITS.indexOf(digit);
    if (index < 0) throw new RangeError('Unknown hand digit: ' + digit);
    const angles = readJointAngles(value);
    eachSide(side, (key, hand) => {
      hand.gesture = 'custom';
      hand.base[index] = angles.slice();
      changed = true;
    });
    return controller;
  }

  function setWrist(side, value = {}) {
    eachSide(side, (key, hand) => {
      hand.wristBase = {
        roll: clamp(finite(value.roll), -0.38, 0.38),
        flex: clamp(finite(value.flex), -0.34, 0.34)
      };
      changed = true;
    });
    return controller;
  }

  function setContact(side, contact = null) {
    eachSide(side, (key, hand) => {
      hand.contact.targetStrength = contact
        ? clamp(finite(contact.strength), 0, 1) : 0;
      hand.contact.targetAcross = contact
        ? clamp(finite(contact.across), -1, 1) : hand.contact.across;
      hand.contact.targetTwist = contact
        ? clamp(finite(contact.twist), -1, 1) : 0;
      changed = true;
    });
    return controller;
  }

  function buildPose() {
    const pose = {};
    for (const side of SIDES) {
      const hand = state[side];
      const digits = {};
      DIGITS.forEach((name, index) => {
        const [mcp, pip, dip] = hand.current[index];
        digits[name] = {mcp, pip, dip};
      });
      pose[side] = {...digits, wrist: {...hand.wristCurrent}};
    }
    return pose;
  }

  function advance(dt) {
    let moving = false;
    for (const side of SIDES) {
      const hand = state[side], contact = hand.contact;
      contact.strength = approach(contact.strength, contact.targetStrength, 0.042, dt);
      contact.across = approach(contact.across, contact.targetAcross, 0.064, dt);
      contact.twist = approach(contact.twist, contact.targetTwist, 0.052, dt);
      const load = contact.strength;
      if (hand.gesture === 'wave') hand.phase += dt;

      for (let digit = 0; digit < DIGITS.length; digit++) {
        const proximity = Math.exp(-0.5 * ((contact.across - FINGER_SPREAD[digit]) / 0.43) ** 2);
        const curl = load * proximity * 0.82;
        const flutter = hand.gesture === 'wave'
          ? Math.sin(hand.phase * 7.4 + digit * 1.13) * (digit === 4 ? 0.035 : 0.095)
          : 0;
        for (let joint = 0; joint < 3; joint++) {
          const target = clamp(hand.base[digit][joint] + curl * JOINT_GAIN[joint] + flutter * JOINT_GAIN[joint], CURL_MIN, CURL_MAX);
          const current = hand.current[digit][joint];
          const releasing = target < current;
          const tau = JOINT_RESPONSE[joint] * (releasing ? 1.28 : 1);
          const next = approach(current, target, tau, dt);
          if (Math.abs(next - current) > 1e-6) moving = true;
          hand.current[digit][joint] = next;
        }
      }

      const wristTarget = {
        roll: clamp(hand.wristBase.roll + load * contact.twist * 0.19, -0.42, 0.42),
        flex: clamp(hand.wristBase.flex + load * (0.035 + Math.abs(contact.twist) * 0.045), -0.38, 0.38)
      };
      for (const key of ['roll', 'flex']) {
        const current = hand.wristCurrent[key];
        const next = approach(current, wristTarget[key], key === 'roll' ? 0.09 : 0.075, dt);
        if (Math.abs(next - current) > 1e-6) moving = true;
        hand.wristCurrent[key] = next;
      }
    }
    return moving;
  }

  const controller = {
    setGesture,
    setFinger,
    setWrist,
    setContact,
    releaseContact(side = 'both') { return setContact(side, null); },
    relax(side = 'both') { return setGesture(side, 'relaxed'); },
    reset() {
      setGesture('both', 'relaxed');
      setContact('both', null);
      setWrist('both');
      return controller;
    },
    step(deltaSeconds) {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return false;
      accumulator = Math.min(accumulator + Math.min(deltaSeconds, MAX_FRAME), MAX_FRAME);
      let moving = false, iterations = 0;
      while (accumulator + 1e-10 >= TICK && iterations < 12) {
        moving = advance(TICK) || moving;
        accumulator -= TICK;
        iterations++;
      }
      if (moving || changed) {
        handRig.pose(buildPose());
        changed = false;
        return true;
      }
      return false;
    },
    snapshot(side = 'both') {
      if (side === 'both') return {left: snapshot('left'), right: snapshot('right')};
      if (!SIDES.includes(side)) throw new RangeError('Hand side must be left, right or both.');
      return snapshot(side);
    },
    get digits() { return DIGITS.slice(); },
    get gestures() { return Object.keys(GESTURES); }
  };

  function snapshot(side) {
    const hand = state[side];
    return {
      gesture: hand.gesture,
      digits: Object.fromEntries(DIGITS.map((name, index) => [name, hand.current[index].slice()])),
      wrist: {...hand.wristCurrent},
      targetWrist: {...hand.wristBase},
      targets: Object.fromEntries(DIGITS.map((name, index) => [name, hand.base[index].slice()])),
      contact: {...hand.contact}
    };
  }

  return controller;
}
