import * as THREE from 'three';
import {createSkirtSurface, HOSIERY_SKIN_GAP} from './geometry.js';
import {createDrape} from './drape.js';
import {createHosieryPair} from './hosiery.js';
import {createBodyOutline} from './body-fit.js';
import {createSoftSkin} from './soft-skin.js';
import {createThreadedSoftSkin} from './soft-skin-thread.js';
import {FOLD_PROFILE_ANCHORS, FOLD_PROFILE_SUBDIVISIONS} from './fold-profile.js';

// How strongly cloth pressed into the body loads the soft skin, and the
// largest share of the skin's depth a garment may press in.
const GARMENT_PRESSURE = 4;
const GARMENT_DEPTH_LIMIT = 0.4;
const GARMENT_CONTACT_RADIUS = 0.05;
const SKIN_FIRMNESS = 55;

export const SKIRT_MATERIALS = {
  cottonJacquard: {m: 1.08, restore: 0.89, wind: 0.96, rate: 0.95, freq: 4300, sample: 'cotton', bend: 1.08},
  twill: {m: 1.18, restore: 1.48, wind: 0.73, rate: 0.93, freq: 4600, sample: 'heavy', bend: 1.0},
  satin: {m: 0.86, restore: 0.93, wind: 1.18, rate: 1.21, freq: 7900, sample: 'nylon', bend: 0.78},
  knit: {m: 1.29, restore: 0.71, wind: 0.74, rate: 0.73, freq: 2900, sample: 'heavy', bend: 1.22},
  modalCrepe: {m: 0.72, restore: 0.78, wind: 1.13, rate: 1.13, freq: 6750, sample: 'cotton', bend: 0.86}
};

const SKIRT_CUTS = {
  pleated: {cut: 0, topRadius: 0.68, hemRadius: 1.02, length: 0.94, pleats: 28, pleatDepth: 0.027},
  aLine: {cut: 1, topRadius: 0.68, hemRadius: 1.04, length: 0.90, pleats: 24, pleatDepth: 0.018},
  straight: {cut: 2, topRadius: 0.68, hemRadius: 0.91, length: 0.88, pleats: 10, pleatDepth: 0.009}
};

function makeWovenTexture(Three) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  context.fillStyle = '#b8b6c0';
  context.fillRect(0, 0, 128, 128);
  context.strokeStyle = 'rgba(48,48,58,0.34)';
  context.lineWidth = 1;
  for (let y = 0; y < 128; y += 4) {
    context.beginPath();
    context.moveTo(0, y + 0.5);
    context.lineTo(128, y + 0.5);
    context.stroke();
  }
  context.strokeStyle = 'rgba(255,255,255,0.17)';
  for (let x = 0; x < 128; x += 4) {
    context.beginPath();
    context.moveTo(x + 0.5, 0);
    context.lineTo(x + 0.5, 128);
    context.stroke();
  }
  const texture = new Three.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = Three.RepeatWrapping;
  texture.repeat.set(3, 5);
  texture.anisotropy = 4;
  return texture;
}

function createSkirtMaterial(Three, presetName) {
  const preset = SKIRT_MATERIALS[presetName] ?? SKIRT_MATERIALS.twill;
  const woven = makeWovenTexture(Three);
  const material = new Three.MeshPhysicalMaterial({
    color: 0x171923,
    map: woven,
    roughness: presetName === 'satin' ? 0.32 : presetName === 'cottonJacquard' ? 0.82 : 0.66,
    metalness: 0.01,
    sheen: presetName === 'satin' ? 0.58 : 0.28,
    sheenColor: new Three.Color(0xa9a7b3),
    sheenRoughness: 0.68,
    clearcoat: 0.12,
    clearcoatRoughness: 0.42,
    side: Three.DoubleSide
  });
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       // vMapUv includes the weave repeat; the hem needs the 0..1 skirt length.
       float skirtLength = vMapUv.y / ${woven.repeat.y.toFixed(1)};
       float hemA = 1.0 - smoothstep(0.002, 0.005, abs(skirtLength - 0.950));
       float hemB = 1.0 - smoothstep(0.002, 0.005, abs(skirtLength - 0.972));
       float selvedge = max(hemA, hemB);
       float foldShade = 0.965 + 0.035 * sin(vMapUv.x * 175.0 + vMapUv.y * 16.0);
       diffuseColor.rgb *= foldShade;
       diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.30, 0.35), selvedge * 0.60);
      `
    );
  };
  material.customProgramCacheKey = () => 'fabric-skirt-woven-v2-' + presetName;
  return material;
}

function createWaistband(Three, fittedSample = null) {
  const group = new Three.Group();
  group.name = 'Fabric-style skirt waistband';
  const band = new Three.Mesh(
    new Three.TorusGeometry(0.68, 0.035, 10, 160),
    new Three.MeshPhysicalMaterial({
      color: 0x10121a,
      roughness: 0.52,
      sheen: 0.18,
      side: Three.DoubleSide
    })
  );
  if (fittedSample) {
    const ring = Array.from({length: 96}, (_, i) => fittedSample(i / 96, 0, new Three.Vector3()));
    band.geometry.dispose();
    band.geometry = new Three.TubeGeometry(new Three.CatmullRomCurve3(ring, true), 192, 0.022, 10, true);
  } else {
    band.position.z = 0.105;
    band.scale.y = 0.86;
  }
  group.add(band);
  return group;
}

/**
 * Coordinates skirt variants, material presets, optional body fitting,
 * and two independent legwear panels.
 */
export function createFabricStudio({
  THREE: Three = THREE,
  bodyGroup,
  rig,
  limbMaterial,
  pelvis = rig?.jointRegistry?.get('Pelvis')?.pivot,
  body = null
, extraSkin = []}) {
  if (!bodyGroup || !rig || !pelvis) {
    throw new Error('Fabric Studio needs a body group, a rig and a pelvis pivot.');
  }

  const drapes = new Map();
  const skirtVariants = new Map();
  let currentCut = 'pleated';
  let currentMaterial = 'twill';
  let currentWind = 0.55;
  let disposed = false;

  const fittedBody = body?.legMeshes?.length === 2 ? body : null;
  const outline = fittedBody && createBodyOutline(fittedBody.meshes.map(mesh => mesh.geometry));

  // Skirt collision uses the fitting outline, or the posed one while the body moves.
  let posedOutline = null, posedPoints = null;
  const contact = outline && {radiusAt: (x, y, z) => (posedOutline ?? outline).radiusAt(x, y, z)};
  const unturn = new Three.Quaternion(), moved = new Three.Vector3();

  const hosiery = createHosieryPair({
    fit: fittedBody && fittedBody.legMeshes.map((mesh, i) => ({
      leg: mesh.geometry,
      foot: fittedBody.footMeshes[i].geometry,
      // One shared piece between the legs, so only one leg carries its sheer layer.
      bridge: i === 0 ? fittedBody.bridgeMesh.geometry : null
    })),
    THREE: Three,
    bodyGroup,
    rig,
    skinMaterial: limbMaterial,
    denier: 20,
    elasticity: 65
  });

  // The fitting surface yields like soft tissue under fingertips and garments.
  const skinMeshes = body?.meshes?.length ? [...body.meshes, ...extraSkin] : null;
  let softSkin = skinMeshes
    ? createSoftSkin({THREE: Three, meshes: skinMeshes, rig, firmness: SKIN_FIRMNESS})
    : null;
  // Add ?thread to the address to run the soft skin in a worker.
  if (softSkin && typeof Worker === 'function' && new URLSearchParams(globalThis.location?.search).has('thread')) {
    try {
      const worker = new Worker(new URL('./soft-skin-worker.js', import.meta.url), {type: 'module'});
      const port = {postMessage: message => worker.postMessage(message), onmessage: null};
      worker.onmessage = event => port.onmessage(event);
      softSkin = createThreadedSoftSkin({THREE: Three, local: softSkin, meshes: skinMeshes, rig,
        firmness: SKIN_FIRMNESS, port, onFail: error => {
          console.error('Soft skin worker failed; running on the main thread.', error);
          worker.terminate();
        }});
      worker.onerror = error => port.onmessage({data: {type: 'error', message: error.message || 'could not load'}});
      console.info('Soft skin is running in a worker.');
    } catch (error) {
      console.error('Could not start the soft skin worker; running on the main thread.', error);
    }
  }
  const skirtToBody = new Three.Matrix4();
  const contactPoint = new Three.Vector3();
  const contactNormal = new Three.Vector3();

  /** Feed this frame's legwear and skirt pressure into the soft skin. */
  function applyGarmentLoads() {
    softSkin.clearLoads();
    // Fitted legwear shares the vertex order of its leg skin.
    if (fittedBody) {
      hosiery.legs.forEach((leg, index) => {
        const load = leg.skinLoad();
        if (load && leg.cloth.visible) {
          softSkin.addVertexLoad(fittedBody.legMeshes[index], load, {gap: HOSIERY_SKIN_GAP});
        }
      });
    }
    const drape = activeSkirt.drape;
    const contacts = drape.contacts;
    // Posed contacts do not match the fitting-pose skin, so they do not press it.
    if (posedOutline || !contacts.count || !activeSkirt.group.visible) return;
    skirtToBody.copy(bodyGroup.matrixWorld).invert().multiply(pelvis.matrixWorld);
    const particles = drape.positions;
    for (let k = 0; k < contacts.count; k++) {
      const offset = contacts.indices[k] * 3;
      const radial = Math.hypot(particles[offset], particles[offset + 1]);
      if (radial < 1e-7) continue;
      contactPoint.set(particles[offset], particles[offset + 1], particles[offset + 2]).applyMatrix4(skirtToBody);
      // The solver pushes cloth out radially, so it presses in radially.
      contactNormal.set(particles[offset] / radial, particles[offset + 1] / radial, 0).transformDirection(skirtToBody);
      softSkin.addLoad(contactPoint,
        Math.min(contacts.depths[k] * GARMENT_PRESSURE, softSkin.maxDepth * GARMENT_DEPTH_LIMIT),
        GARMENT_CONTACT_RADIUS, contactNormal);
    }
  }

  function makeSkirt(cutName) {
    const settings = SKIRT_CUTS[cutName] ?? SKIRT_CUTS.pleated;
    const surface = createSkirtSurface({...settings, outline, contact});
    const group = new Three.Group();
    group.name = 'Fabric Lab skirt · ' + cutName;
    const mesh = new Three.Mesh(surface.geometry, createSkirtMaterial(Three, currentMaterial));
    mesh.name = 'Skirt cloth · ' + cutName;
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.renderOrder = 3;
    group.add(mesh, createWaistband(Three, outline && surface.sample));
    pelvis.add(group);

    const physics = {...SKIRT_MATERIALS[currentMaterial]};
    const drape = createDrape({
      THREE: Three,
      mesh,
      sampleSurface: surface.sample,
      bodyRadiusAt: surface.bodyRadiusAt,
      contactRadiusAt: surface.contactRadiusAt,
      material: physics,
      profileAnchors: FOLD_PROFILE_ANCHORS,
      profileSubdivisions: FOLD_PROFILE_SUBDIVISIONS
    });
    const record = {group, mesh, drape, physics, material: mesh.material, surface, settings, cutName};
    skirtVariants.set(cutName, record);
    drapes.set(settings.cut, drape);
    return record;
  }

  function activateSkirt(cutName = currentCut) {
    const settings = SKIRT_CUTS[cutName] ?? SKIRT_CUTS.pleated;
    let drape = drapes.get(settings.cut);
    let record = skirtVariants.get(cutName);
    if (!record) record = makeSkirt(cutName);
    else if (!drape) {
      drape = record.drape;
      drapes.set(settings.cut, drape);
    }
    if (drape) {
      drape.reset();
      drape.flush();
    }
    for (const variant of skirtVariants.values()) variant.group.visible = variant === record;
    return record;
  }

  let activeSkirt = makeSkirt('pleated');
  drapes.set(SKIRT_CUTS.pleated.cut, activeSkirt.drape);

  /**
   * Carry the skirt with a posed pelvis and collide it with the posed body.
   * state: {pelvis: {q, t}, points, ids} in body space, or null for the fitting pose.
   */
  function setPose(state) {
    for (const {group} of skirtVariants.values()) {
      if (state) { group.quaternion.copy(state.pelvis.q); group.position.copy(state.pelvis.t); }
      else { group.quaternion.identity(); group.position.set(0, 0, 0); }
    }
    if (!state || !outline) { posedOutline = null; return; }
    const {points, ids, pelvis: bone} = state;
    if (posedPoints?.length !== ids.length * 3) posedPoints = new Float32Array(ids.length * 3);
    unturn.copy(bone.q).invert();
    const {x, y, z, w} = unturn, t = bone.t;
    for (let i = 0; i < ids.length; i++) {
      const at = ids[i] * 3, px = points[at] - t.x, py = points[at + 1] - t.y, pz = points[at + 2] - t.z;
      const tx = 2 * (y * pz - z * py), ty = 2 * (z * px - x * pz), tz = 2 * (x * py - y * px);
      posedPoints[i * 3] = px + w * tx + y * tz - z * ty;
      posedPoints[i * 3 + 1] = py + w * ty + z * tx - x * tz;
      posedPoints[i * 3 + 2] = pz + w * tz + x * ty - y * tx;
    }
    posedOutline = createBodyOutline([], {points: posedPoints});
  }

  function setSkirtCut(cutName) {
    if (!SKIRT_CUTS[cutName]) throw new RangeError('Unknown skirt cut: ' + cutName);
    currentCut = cutName;
    activeSkirt = activateSkirt(cutName);
    return activeSkirt;
  }

  function setSkirtMaterial(materialName) {
    if (!SKIRT_MATERIALS[materialName]) throw new RangeError('Unknown skirt material: ' + materialName);
    currentMaterial = materialName;
    for (const record of skirtVariants.values()) {
      const next = createSkirtMaterial(Three, materialName);
      record.material.map?.dispose?.();
      record.material.dispose();
      Object.assign(record.physics, SKIRT_MATERIALS[materialName]);
      record.mesh.material = next;
      record.material = next;
    }
    const params = SKIRT_MATERIALS[currentMaterial];
    for (const record of skirtVariants.values()) {
      record.drape.reset();
      record.drape.flush();
    }
    return params;
  }

  function setWind(value) {
    currentWind = Three.MathUtils.clamp(Number(value) || 0, 0, 1);
  }

  function setLegwearVisible(visible) {
    for (const leg of hosiery.legs) {
      leg.skin.visible = visible;
      leg.cloth.visible = visible;
    }
  }

  function setSkirtVisible(visible) {
    for (const record of skirtVariants.values()) record.group.visible = visible && record === activeSkirt;
  }

  function step(dt) {
    if (disposed) return;
    bodyGroup.updateMatrixWorld(true);
    activeSkirt.drape.step(dt, currentWind);
    hosiery.step(dt);
    if (softSkin) {
      applyGarmentLoads();
      softSkin.step(dt);
    }
  }

  function repair() {
    hosiery.repair();
  }

  function undo() {
    return hosiery.undo();
  }

  function reset() {
    for (const record of skirtVariants.values()) record.drape.reset();
    hosiery.reset();
    softSkin?.reset();
  }

  function setSkinFirmness(value) {
    return softSkin?.setFirmness(value);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const record of skirtVariants.values()) {
      record.drape.dispose();
      record.material.map?.dispose?.();
      record.material.dispose();
      record.mesh.geometry.dispose();
      record.group.removeFromParent();
    }
    drapes.clear();
    skirtVariants.clear();
    hosiery.dispose();
    softSkin?.dispose();
  }

  function skirtMeshes() {
    return [...skirtVariants.values()].map(record => record.mesh);
  }

  function hosieryMeshes() {
    return hosiery.legs.map(leg => leg.cloth);
  }

  return {
    step,
    repair,
    undo,
    reset,
    dispose,
    setWind,
    setSkirtCut,
    setPose,
    setSkirtMaterial,
    setLegwearVisible,
    setSkirtVisible,
    setSkinFirmness,
    getDrape: () => activeSkirt.drape,
    get softSkin() { return softSkin; },
    get skirt() { return activeSkirt; },
    get hosiery() { return hosiery; },
    get drapes() { return drapes; },
    skirtMeshes,
    hosieryMeshes,
    get currentMaterial() { return currentMaterial; },
    get currentCut() { return currentCut; }
  };
}
