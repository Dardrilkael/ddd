/**
 * Anatomical joint positions and an overlay to check them. Z up, +Y front.
 * Heights are fractions of stature; depth is measured from the body meshes.
 */
export function createSkeleton({THREE, meshes, stature, floorZ, landmarks, shoulderGirdle = null}) {
  const H = stature, z = f => floorZ + f * H;
  const legs = meshes.filter(m => m.geometry.userData.bodySurface?.kind !== 'upper-body');
  // Middle of one side's cross-section at a height, so a joint sits inside the limb.
  const centre = (side, f, fallbackX) => {
    const box = new THREE.Box3(), p = new THREE.Vector3();
    for (const {geometry} of legs) {
      const position = geometry.getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i);
        if (p.x * side > 0.02 && Math.abs(p.z - z(f)) < 0.006 * H) box.expandByPoint(p);
      }
    }
    if (box.isEmpty()) return new THREE.Vector3(side * fallbackX * H, 0, z(f));
    return box.getCenter(new THREE.Vector3()).setZ(z(f));
  };
  const joints = {};
  const add = (name, parent, position) => { joints[name] = {parent, position}; };
  const mid = f => new THREE.Vector3(0, centre(1, f, 0.055).y, z(f));
  add('pelvis', null, mid(0.52));
  add('spine', 'pelvis', mid(0.62));
  add('chest', 'spine', mid(0.72));
  add('neck', 'chest', mid(0.82));
  add('head', 'neck', mid(0.872));
  for (const [key, side] of [['left', -1], ['right', 1]]) {
    const hip = centre(side, 0.52, 0.052).setX(side * 0.052 * H);
    add(key + 'Hip', 'pelvis', hip);
    add(key + 'Knee', key + 'Hip', centre(side, 0.285, 0.055));
    const ankle = centre(side, 0.045, 0.055);
    add(key + 'Ankle', key + 'Knee', ankle);
    add(key + 'Toe', key + 'Ankle', new THREE.Vector3(ankle.x, ankle.y + 0.1 * H, z(0.008)));
    if (!landmarks) continue;
    const origin = new THREE.Vector3(...landmarks.shoulderOrigin);
    const axis = new THREE.Vector3(...landmarks.armAxis).normalize();
    origin.x *= side;
    axis.x *= side;
    const along = s => origin.clone().addScaledVector(axis, s * H);
    if (shoulderGirdle) {
      for (const marker of shoulderGirdle.landmarks(key)) {
        joints[marker.name] = {
          parent: marker.parent,
          position: marker.position,
          radius: marker.radius
        };
      }
    } else {
      add(key + 'Shoulder', 'chest', origin);
    }
    add(key + 'Elbow', key + 'Shoulder', along(0.1463));
    add(key + 'Wrist', key + 'Elbow', along(0.28014));
    add(key + 'Fingertip', key + 'Wrist', along(0.38507));
  }
  return joints;
}

/** Bones and joint dots drawn over the body. */
export function createSkeletonOverlay(THREE, joints) {
  const group = new THREE.Group();
  group.name = 'Skeleton overlay';
  group.visible = false;
  const names = Object.keys(joints);
  const top = {depthTest: false, depthWrite: false, transparent: true};
  const dot = new THREE.SphereGeometry(1, 10, 8);
  const paint = new THREE.MeshBasicMaterial({color: 0xffc53d, ...top});
  const dots = names.map(name => {
    const mesh = new THREE.Mesh(dot, paint);
    mesh.scale.setScalar(joints[name].radius ?? 0.045);
    return mesh;
  });
  const linked = names.filter(name => joints[name].parent);
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.Float32BufferAttribute(linked.length * 6, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({color: 0xffffff, ...top}));
  for (const object of [lines, ...dots]) {
    object.renderOrder = 10;
    object.frustumCulled = false;
    group.add(object);
  }
  group.update = positions => {
    names.forEach((name, i) => dots[i].position.copy(positions[name]));
    const p = geometry.getAttribute('position');
    linked.forEach((name, i) => {
      p.setXYZ(i * 2, ...positions[joints[name].parent].toArray());
      p.setXYZ(i * 2 + 1, ...positions[name].toArray());
    });
    p.needsUpdate = true;
  };
  return group;
}
