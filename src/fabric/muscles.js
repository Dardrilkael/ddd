/**
 * Inner muscles of the seat and thigh. Each runs between two bone attachments and
 * keeps roughly its volume: shortened it swells the skin, stretched it flattens. Z up, +Y front.
 */
// from/to: [joint, x, y, z] offsets as fractions of stature (x is away from the midline).
const MUSCLES = [
  {name: 'Glute', from: ['Hip', 0.006, -0.042, 0.065], to: ['Knee', 0.015, -0.02, 0.16], carry: ['pelvis', 'thigh'], radius: 0.068, face: -1},
  {name: 'Quadriceps', from: ['Hip', 0.012, 0.022, 0], to: ['Knee', 0, 0.024, 0.04], carry: ['pelvis', 'thigh'], knee: 0.028, radius: 0.045, face: 1},
  {name: 'Hamstrings', from: ['Hip', -0.01, -0.035, -0.04], to: ['Knee', 0, -0.025, 0.04], carry: ['pelvis', 'thigh'], knee: -0.025, radius: 0.042, face: -1}
];
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

// Half depth measured on the default body, as a fraction of stature, at mid thigh and at the hip.
const AVERAGE = {thigh: 0.0476, hips: 0.0692};

export function createMuscles({THREE, skeleton, stature: H, rest, normals, allowed}) {
  // Front-to-back half depth of the right leg side at one height.
  const halfDepth = z => {
    let low = Infinity, high = -Infinity;
    rest.forEach((p, i) => {
      if (!allowed(i) || p.x <= 0.02 || Math.abs(p.z - z) > 0.006 * H) return;
      low = Math.min(low, p.y);
      high = Math.max(high, p.y);
    });
    return high > low ? (high - low) / 2 / H : null;
  };
  const hip = skeleton.rightHip.position.z, knee = skeleton.rightKnee.position.z;
  const build = {};
  for (const [name, z] of [['thigh', (hip + knee) / 2], ['hips', hip]]) {
    const measured = halfDepth(z);
    build[name] = {measured, scale: measured ? Math.min(1.4, Math.max(0.7, measured / AVERAGE[name])) : 1};
  }
  const list = [-1, 1].flatMap(side => MUSCLES.map(m => {
    const key = side < 0 ? 'left' : 'right';
    // Thickness sets both how big a muscle is and how far it sits from the bone.
    const {scale} = build[m.name === 'Glute' ? 'hips' : 'thigh'];
    const point = ([joint, x, y, z]) => skeleton[key + joint].position.clone()
      .add(new THREE.Vector3(side * x * scale * H, y * scale * H, z * H));
    const from = point(m.from), to = point(m.to), along = to.clone().sub(from), R = m.radius * scale * H;
    const skin = [], p = new THREE.Vector3();
    rest.forEach((vertex, i) => {
      if (!allowed(i) || vertex.x * side <= 0) return;
      const t = p.subVectors(vertex, from).dot(along) / along.lengthSq();
      if (t <= 0 || t >= 1) return;
      const distance = p.addScaledVector(along, -t).length();
      const weight = (4 * t * (1 - t)) ** 2 * smooth(2.4 * R, R, distance) * smooth(0, 0.7, normals[i].y * m.face);
      if (weight > 0.01) skin.push([i, weight]);
    });
    return {...m, side, from, to, length: along.length(), wrap: (m.knee ?? 0) * scale * H, R, skin};
  }));

  const a = new THREE.Vector3(), b = new THREE.Vector3();
  // Posed attachment points and how much the belly swells (negative: flattens).
  const state = bone => list.map(m => {
    const carry = (target, point, part) => {
      const {q, t} = bone(part, m.side);
      return target.copy(point).applyQuaternion(q).add(t);
    };
    carry(a, m.from, m.carry[0]);
    carry(b, m.to, m.carry[1]);
    // Bending the knee stretches what runs in front of it and slackens what runs behind.
    const length = a.distanceTo(b) + m.wrap * bone('thigh', m.side).q.angleTo(bone('shin', m.side).q);
    const gain = Math.min(0.35, Math.max(-0.15, Math.sqrt(m.length / length) - 1));
    return {muscle: m, from: a.clone(), to: b.clone(), length, gain};
  });

  return {
    list,
    build,
    state,
    /** Add each muscle's swelling to the rest-space offsets. */
    bulge(out, bone) {
      for (const {muscle, gain} of state(bone)) {
        for (const [i, weight] of muscle.skin) {
          const amount = gain * muscle.R * weight;
          out[i * 3] += normals[i].x * amount;
          out[i * 3 + 1] += normals[i].y * amount;
          out[i * 3 + 2] += normals[i].z * amount;
        }
      }
    }
  };
}

/** Muscle shapes drawn with the skeleton, to check where they sit. */
export function createMuscleOverlay(THREE, muscles) {
  const group = new THREE.Group();
  const ball = new THREE.SphereGeometry(1, 12, 8);
  const paint = new THREE.MeshBasicMaterial({color: 0xd9534f, wireframe: true, transparent: true, opacity: 0.35, depthTest: false});
  const shapes = muscles.list.map(() => group.add(new THREE.Mesh(ball, paint)).children.at(-1));
  const up = new THREE.Vector3(0, 0, 1);
  group.update = bone => muscles.state(bone).forEach(({muscle, from, to, length, gain}, i) => {
    const shape = shapes[i], radius = muscle.R * 0.55 * (1 + 2 * gain);
    const span = from.distanceTo(to);
    shape.position.lerpVectors(from, to, 0.5);
    shape.quaternion.setFromUnitVectors(up, to.sub(from).normalize());
    shape.scale.set(radius, radius, span / 2);
  });
  return group;
}
