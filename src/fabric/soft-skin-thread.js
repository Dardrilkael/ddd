/**
 * Runs the soft skin in a worker. The main thread keeps a soft skin that never
 * steps: it answers the calls that need an answer at once (anchors, presses,
 * settings) and takes over if the worker fails. Each frame the calls and the
 * pose go to the worker, and the positions and normals come back one frame later.
 */
const LOADS = new Set(['addLoad', 'addVertexLoad', 'clearLoads']);
const attributes = mesh => [mesh.geometry.getAttribute('position'), mesh.geometry.getAttribute('normal')];

/** Knee and ankle pivots are all the soft skin reads from the rig. */
function rigHeights(Three, rig) {
  const found = [];
  for (const name of ['Left knee', 'Right knee', 'Left ankle', 'Right ankle']) {
    const pivot = rig?.jointRegistry?.get(name)?.pivot;
    if (!pivot) continue;
    const world = pivot.getWorldPosition(new Three.Vector3());
    found.push([name, pivot.parent ? pivot.parent.worldToLocal(world).z : world.z]);
  }
  return found;
}

export function createThreadedSoftSkin({THREE: Three, local, meshes, rig, firmness, port, onFail}) {
  const indexOf = new Map(meshes.map((mesh, i) => [mesh, i]));
  const pack = value => value?.isVector3 ? {v: value.toArray()}
    : indexOf.has(value) ? {m: indexOf.get(value)}
      : value && typeof value === 'object' ? structuredClone(value) : value;
  let calls = [], motion = null, waiting = 0, busy = false, failed = false;
  let displacement = null, structures = null, idle = [];
  const presses = new Map(); // presses the worker must know about

  port.postMessage({type: 'init', firmness, rig: rigHeights(Three, rig), meshes: meshes.map(mesh => ({
    position: attributes(mesh)[0].array.slice(),
    normal: attributes(mesh)[1].array.slice(),
    index: mesh.geometry.index.array.slice(),
    userData: JSON.parse(JSON.stringify(mesh.userData)),
    geometryData: JSON.parse(JSON.stringify(mesh.geometry.userData))
  }))});

  function fail(error) {
    if (failed) return;
    failed = true;
    idle.forEach(done => done()); idle = [];
    onFail?.(error);
  }

  port.onmessage = ({data}) => {
    if (data.type === 'error') return fail(new Error(data.message));
    busy = false;
    for (const {mesh, position, normal} of data.changed) {
      const [p, n] = attributes(meshes[mesh]);
      p.array.set(position); n.array.set(normal);
      p.needsUpdate = n.needsUpdate = true;
    }
    displacement = data.displacement ?? displacement;
    structures = data.structures;
    if (waiting) send(); else { idle.forEach(done => done()); idle = []; }
  };

  function send() {
    // All the time since the last pose, so velocities come out right. The
    // soft skin limits how many steps it takes by itself.
    const dt = waiting;
    const posed = motion && {
      points: motion.points, rotation: motion.rotation,
      parts: motion.parts.map(part => ({mesh: indexOf.get(part.source), weld: part.weld}))
    };
    port.postMessage({type: 'frame', calls, motion: posed, dt});
    calls = []; waiting = 0; busy = true;
  }

  /** Queue a call for the worker. */
  const queue = (name, args) => calls.push([name, args.map(pack)]);
  /** Apply a call here and in the worker. */
  const both = name => (...args) => { queue(name, args); return local[name](...args); };

  const threaded = Object.create(local);
  const own = {
    setVolumetric: both('setVolumetric'),
    setDetail: both('setDetail'),
    tuneBreast: both('tuneBreast'),
    setFirmness: both('setFirmness'),
    setElasticityMultiplier: both('setElasticityMultiplier'),
    setTissue: both('setTissue'),
    reset: both('reset'),
    beginPress(...args) {
      const id = local.beginPress(...args);
      if (id >= 0) { presses.set(id, true); queue('beginPress', [id, ...args]); }
      return id;
    },
    movePress(id, ...args) { queue('movePress', [id, ...args]); return local.movePress(id, ...args); },
    endPress(id) { queue('endPress', [id]); presses.delete(id); return local.endPress(id); },
    clearLoads() {
      // Loads that were never sent are replaced, not added to.
      calls = calls.filter(([name]) => !LOADS.has(name));
      queue('clearLoads', []);
    },
    addLoad: (...args) => queue('addLoad', args),
    addVertexLoad: (...args) => queue('addVertexLoad', args),
    bounce: () => queue('bounce', []),
    drive(next, dt) { if (failed) return local.drive(next, dt); motion = next; },
    step(dt) {
      if (failed) return local.step(dt);
      waiting += dt;
      if (!busy) send();
    },
    displacementAt(mesh, i, target = new Three.Vector3()) {
      if (failed || !displacement) return local.displacementAt(mesh, i, target);
      return target.fromArray(displacement[indexOf.get(mesh)], i * 3);
    },
    depthAt(mesh, i) {
      if (failed || !displacement) return local.depthAt(mesh, i);
      const d = displacement[indexOf.get(mesh)], n = local.restNormalAt(mesh, i);
      return -(d[i * 3] * n[0] + d[i * 3 + 1] * n[1] + d[i * 3 + 2] * n[2]);
    },
    /** Resolves once the worker has caught up; used by tests. */
    settled: () => busy && !failed ? new Promise(done => idle.push(done)) : Promise.resolve()
  };
  Object.defineProperties(threaded, Object.fromEntries(
    Object.entries(own).map(([name, value]) => [name, {value, enumerable: true}])));
  Object.defineProperty(threaded, 'structures', {get: () => structures ?? local.structures});
  return threaded;
}

/** The worker's side: build a soft skin from the copies and run each frame. */
export function hostSoftSkin(port, Three, createSoftSkin) {
  let skin, meshes, versions;
  const ids = new Map(); // main thread press id -> worker press id
  const unpack = value => value && typeof value === 'object' && value.v ? new Three.Vector3().fromArray(value.v)
    : value && typeof value === 'object' && 'm' in value ? meshes[value.m] : value;

  function init({meshes: copies, rig, firmness}) {
    meshes = copies.map(copy => {
      const geometry = new Three.BufferGeometry();
      geometry.setAttribute('position', new Three.BufferAttribute(copy.position, 3));
      geometry.setAttribute('normal', new Three.BufferAttribute(copy.normal, 3));
      geometry.setIndex(new Three.BufferAttribute(copy.index, 1));
      geometry.userData = copy.geometryData;
      const mesh = new Three.Mesh(geometry);
      mesh.userData = copy.userData;
      return mesh;
    });
    const registry = new Map(rig.map(([name, z]) => [name, {pivot: {
      parent: null, getWorldPosition: target => target.set(0, 0, z)}}]));
    skin = createSoftSkin({THREE: Three, meshes, rig: {jointRegistry: registry}, firmness});
    versions = meshes.map(() => '');
  }

  function frame({calls, motion, dt}) {
    for (const [name, args] of calls) {
      const values = args.map(unpack);
      if (name === 'beginPress') { const [id, ...rest] = values; ids.set(id, skin.beginPress(...rest)); }
      else if (name === 'movePress' || name === 'endPress') skin[name](ids.get(values[0]), ...values.slice(1));
      else skin[name](...values);
    }
    skin.drive(motion && {...motion, parts: motion.parts.map(part => ({source: meshes[part.mesh], weld: part.weld}))}, dt);
    skin.step(dt);
    // After a call, send everything: the main thread may have redrawn a mesh.
    const changed = [];
    meshes.forEach((mesh, i) => {
      const [p, n] = attributes(mesh), version = `${p.version}/${n.version}`;
      if (version === versions[i] && !calls.length) return;
      versions[i] = version;
      changed.push({mesh: i, position: p.array, normal: n.array});
    });
    const displacement = changed.length ? meshes.map(mesh => skin.displacementsOf(mesh)) : null;
    port.postMessage({type: 'frame', changed, displacement, structures: skin.structures});
  }

  port.onmessage = ({data}) => {
    try {
      if (data.type === 'init') init(data); else frame(data);
    } catch (error) {
      port.postMessage({type: 'error', message: String(error?.stack ?? error)});
    }
  };
}
