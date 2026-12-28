/**
 * Lightweight shoulder-girdle kinematics for the anatomical skeleton overlay.
 *
 * Studio axes: Z up, +Y anterior, -X body-left. Lengths are fractions of
 * stature. This is a deterministic character-rig approximation, not a
 * clinical or patient-specific biomechanics model.
 *
 * Motion trends are based on measured shoulder-complex kinematics:
 * - https://pmc.ncbi.nlm.nih.gov/articles/PMC10078813/
 * - https://pmc.ncbi.nlm.nih.gov/articles/PMC2759875/
 * - https://pmc.ncbi.nlm.nih.gov/articles/PMC12398250/
 */
const DEG = Math.PI / 180;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/**
 * A smooth, coupled first-order shoulder-girdle response to the existing
 * humeral-abduction control. Scapular motion begins immediately; there is no
 * hard-coded 30-degree "setting phase".
 */
export function shoulderGirdleAngles(elevationDegrees, internalRotationDegrees = 0) {
  const elevation = clamp(Number.isFinite(elevationDegrees) ? elevationDegrees : 0, 0, 90);
  const internalRotation = clamp(Number.isFinite(internalRotationDegrees) ? internalRotationDegrees : 0, -55, 79);
  const t = elevation / 90;
  const smoothStep = (a, b, value) => {
    const x = clamp((value - a) / (b - a), 0, 1);
    return x * x * (3 - 2 * x);
  };
  // MRI at 90° humeral abduction measured 16.5° scapular anterior tilt at
  // 90° internal rotation, with the steepest increase beyond 60°. Use a
  // quadratic response and scale by elevation; this is a character-rig
  // interpolation of that one measured condition, not a universal ROM law.
  const internalRotationTilt = 16.5 * (Math.max(0, internalRotation) / 90) ** 2
    * (elevation / 90);
  // Nonlinear response curves avoid baking a constant scapulohumeral ratio
  // into the rig. Their end values are conservative animation targets.
  const response = (maximum, linearShare, power) =>
    maximum * (linearShare * t + (1 - linearShare) * t ** power);
  return {
    elevation,
    scapularUpwardRotation: response(34, 0.82, 2),
    scapularPosteriorTilt: response(10, 0.72, 1.5) - internalRotationTilt,
    humeralInternalRotation: internalRotation,
    scapularAnteriorTiltFromInternalRotation: internalRotationTilt,
    scapularExternalRotation: response(8, 0.58, 1.4),
    clavicleElevation: response(11, 0.8, 1.7),
    clavicleRetraction: response(12, 0.4, 1.5)
  };
}

/**
 * Build left/right landmarks from the existing upper-body shoulder origins.
 * The generated skin and its shoulder shapes remain authoritative; this rig
 * drives the anatomical overlay only in this first integration pass.
 */
export function createShoulderGirdle({THREE, stature, floorZ, landmarks}) {
  if (!THREE?.Vector3 || !Number.isFinite(stature) || stature <= 0
      || !Number.isFinite(floorZ) || !Array.isArray(landmarks?.shoulderOrigin)
      || landmarks.shoulderOrigin.length !== 3) {
    throw new TypeError('Shoulder girdle requires THREE, stature, floorZ and shoulderOrigin landmarks.');
  }

  const V = (...values) => new THREE.Vector3(...values);
  const H = stature;
  const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
  const definitions = {};

  for (const sideName of ['left', 'right']) {
    const side = sideName === 'left' ? -1 : 1;
    const shoulder = V(...landmarks.shoulderOrigin);
    shoulder.x *= side;

    // Approximate sternoclavicular point at the medial, anterior upper sternum.
    const sternoclavicular = V(side * 0.022 * H,
      shoulder.y + 0.037 * H, floorZ + 0.808 * H);
    // Acromion/AC rest point sits just superior and lateral to the glenoid centre.
    const acromioclavicular = shoulder.clone().add(V(side * 0.018 * H, -0.003 * H, 0.029 * H));

    const scapulaRest = {
      Coracoid: V(-side * 0.006 * H, 0.024 * H, 0.010 * H),
      ScapularSpine: V(-side * 0.038 * H, -0.012 * H, 0.020 * H),
      MedialBorder: V(-side * 0.064 * H, -0.009 * H, -0.092 * H),
      InferiorAngle: V(-side * 0.050 * H, -0.005 * H, -0.185 * H)
    };

    const rest = {
      Sternoclavicular: sternoclavicular,
      ClavicleMid: sternoclavicular.clone().lerp(acromioclavicular, 0.5)
        .add(V(0, 0.0025 * H, 0.0015 * H)),
      Acromioclavicular: acromioclavicular,
      Acromion: acromioclavicular.clone(),
      Shoulder: shoulder,
      ...Object.fromEntries(Object.entries(scapulaRest).map(([name, offset]) =>
        [name, shoulder.clone().add(offset)]))
    };

    definitions[sideName] = {
      rest,
      scapulaRest,
      side,
      shoulder,
      sternoclavicular,
      acromioclavicular
    };
  }

  const parents = {
    Sternoclavicular: 'chest',
    ClavicleMid: 'Sternoclavicular',
    Acromioclavicular: 'ClavicleMid',
    Acromion: 'Acromioclavicular',
    Shoulder: 'Acromion',
    Coracoid: 'Shoulder',
    ScapularSpine: 'Shoulder',
    MedialBorder: 'ScapularSpine',
    InferiorAngle: 'MedialBorder'
  };
  const radii = {
    Sternoclavicular: 0.024,
    ClavicleMid: 0.018,
    Acromioclavicular: 0.022,
    Acromion: 0.026,
    Shoulder: 0.04,
    Coracoid: 0.018,
    ScapularSpine: 0.018,
    MedialBorder: 0.014,
    InferiorAngle: 0.023
  };

  const names = Object.keys(parents);
  return {
    landmarks(sideName) {
      const side = definitions[sideName];
      if (!side) throw new RangeError('Unknown shoulder side: ' + sideName);
      return names.map(name => ({
        name: sideName + name,
        parent: name === 'Shoulder' ? sideName + 'Acromion'
          : name === 'Sternoclavicular' ? 'chest' : sideName + parents[name],
        position: side.rest[name].clone(),
        radius: radii[name] * H
      }));
    },

    angles: shoulderGirdleAngles,

    pose(sideName, elevationDegrees = 0, internalRotationDegrees = 0) {
      const side = definitions[sideName];
      if (!side) throw new RangeError('Unknown shoulder side: ' + sideName);
      const angles = shoulderGirdleAngles(elevationDegrees, internalRotationDegrees);
      const clavicle = side.acromioclavicular.clone().sub(side.sternoclavicular)
        .applyAxisAngle(Y, -side.side * angles.clavicleElevation * DEG)
        .applyAxisAngle(Z, -side.side * angles.clavicleRetraction * DEG);
      const acromion = side.sternoclavicular.clone().add(clavicle);
      const clavicleMid = side.sternoclavicular.clone().lerp(acromion, 0.5)
        .add(V(0, 0.0025 * H, 0.0015 * H));

      const upward = side.side * angles.scapularUpwardRotation * DEG;
      const posterior = angles.scapularPosteriorTilt * DEG;
      const external = side.side * angles.scapularExternalRotation * DEG;
      const out = {
        Sternoclavicular: side.sternoclavicular.clone(),
        ClavicleMid: clavicleMid,
        Acromioclavicular: acromion.clone(),
        Acromion: acromion.clone(),
        Shoulder: side.shoulder.clone()
      };
      for (const [name, offset] of Object.entries(side.scapulaRest)) {
        out[name] = side.shoulder.clone().add(offset.clone()
          .applyAxisAngle(Y, upward)
          .applyAxisAngle(X, posterior)
          .applyAxisAngle(Z, external));
      }
      return out;
    }
  };
}
