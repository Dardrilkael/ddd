import * as THREE from 'three';
import {
  createLegSurface,
  computeBoneDeformationMatrices
} from './geometry.js';
import {computeNormals} from './fast-normals.js';

function transformPoint(x, y, z, matrix) {
  const e = matrix.elements;
  return [
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14]
  ];
}

function createIntegrityTexture(Three) {
  // One 512 × 512 alpha texture stores the local panel integrity mask.
  // 1024 × 1536 RGB mask with separate intact/lip/fray channels plus a
  // filtered 256 × 384 opening field; do not treat this as equivalent.
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const texture = new Three.CanvasTexture(canvas);
  texture.wrapS = Three.RepeatWrapping;
  texture.wrapT = Three.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  texture.generateMipmaps = true;
  return {canvas, context, texture};
}

function createHosieryMaterial(Three, texture, denier = 20) {
  const material = new Three.MeshPhysicalMaterial({
    color: 0x191a22,
    map: texture,
    alphaMap: texture,
    transparent: true,
    opacity: 0.70,
    alphaTest: 0.025,
    depthWrite: false,
    side: Three.DoubleSide,
    roughness: 0.34,
    metalness: 0.015,
    clearcoat: 0.22,
    clearcoatRoughness: 0.34,
    sheen: 0.26,
    sheenColor: new Three.Color(0x777183),
    sheenRoughness: 0.62
  });
  material.userData.fabric = {kind: 'hosiery', denier};
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       float yarnLine = 0.5 + 0.5 * sin(vMapUv.x * 1280.0 + 1.7 * sin(vMapUv.y * 48.0));
       float knitLine = 0.5 + 0.5 * sin(vMapUv.y * 920.0);
       float fiber = 0.965 + 0.035 * yarnLine * knitLine;
       diffuseColor.rgb *= fiber;
       diffuseColor.rgb += vec3(0.012, 0.010, 0.018) * (1.0 - yarnLine) * 0.24;
      `
    );
  };
  material.customProgramCacheKey = () => 'fabric-hosiery-yarn-v1';
  return material;
}

/**
 * One procedural legwear panel with articulated deformation, localized
 * stretch response, and editable integrity-mask regions.
 */
export function createHosieryLeg({
  THREE: Three = THREE,
  bodyGroup,
  side,
  hip,
  knee,
  ankle,
  skinMaterial,
  denier = 20,
  elasticity = 65,
  fit = null
}) {
  const base = createLegSurface({side, bodyGroup, hip, knee, ankle, fit: fit?.leg});
  const skinGeometry = base.geometry;
  const clothGeometry = base.geometry.clone();
  clothGeometry.attributes.position.array.set(base.clothRest);
  clothGeometry.attributes.position.needsUpdate = true;
  clothGeometry.computeVertexNormals();
  clothGeometry.computeBoundingSphere();

  const integrity = createIntegrityTexture(Three);
  const clothMaterial = createHosieryMaterial(Three, integrity.texture, denier);
  clothMaterial.opacity = Three.MathUtils.lerp(0.56, 0.78, Three.MathUtils.clamp(denier / 80, 0, 1));
  const skin = new Three.Mesh(skinGeometry, skinMaterial.clone());
  const cloth = new Three.Mesh(clothGeometry, clothMaterial);
  skin.name = side < 0 ? 'Left hosiery skin support' : 'Right hosiery skin support';
  cloth.name = side < 0 ? 'Left legwear' : 'Right legwear';
  skin.frustumCulled = false;
  cloth.frustumCulled = false;
  skin.renderOrder = 1;
  cloth.renderOrder = 2;
  skin.userData.legSide = side;
  cloth.userData.legSide = side;
  bodyGroup.add(skin, cloth);

  // Optional foot and inner-bridge meshes are separate surfaces; give them matching
  // static sheer shells.
  const shells = [[fit?.foot, 'foot', 0.004], [fit?.bridge, 'seat', 0.006]]
    .filter(([source]) => source)
    .map(([source, part, offset]) => {
      const geometry = source.clone();
      const position = geometry.getAttribute('position');
      const normal = geometry.getAttribute('normal');
      for (let i = 0; i < position.count; i++) {
        position.setXYZ(i,
          position.getX(i) + normal.getX(i) * offset,
          position.getY(i) + normal.getY(i) * offset,
          position.getZ(i) + normal.getZ(i) * offset);
      }
      const shell = new Three.Mesh(geometry, clothMaterial);
      shell.name = (side < 0 ? 'Left' : 'Right') + ' legwear ' + part;
      shell.frustumCulled = false;
      shell.renderOrder = 2;
      cloth.add(shell);
      return shell;
    });

  const vertexCount = base.restPositions.length / 3;
  const dragOffset = new Float32Array(vertexCount * 3);
  const dragVelocity = new Float32Array(vertexCount * 3);
  const targetOffset = new Float32Array(vertexCount * 3);
  const uvAttribute = clothGeometry.attributes.uv;
  const scratch = new Three.Vector3();
  const snapshots = [];
  const holes = [];
  let activeDrag = null;
  let disposed = false;
  let tearCount = 0;
  let currentElasticity = elasticity;
  let currentDenier = denier;
  let loadLive = false;

  const skinOutput = skinGeometry.attributes.position.array;
  const clothOutput = clothGeometry.attributes.position.array;

  function deformBase(rest, output, matrices, addShell = false) {
    const weights = base.weights;
    const a = matrices[0].elements;
    const b = matrices[1].elements;
    const c = matrices[2].elements;
    for (let index = 0; index < vertexCount; index++) {
      const offset = index * 3;
      const x = rest[offset], y = rest[offset + 1], z = rest[offset + 2];
      const w0 = weights[offset], w1 = weights[offset + 1], w2 = weights[offset + 2];
      const ax = a[0] * x + a[4] * y + a[8] * z + a[12];
      const ay = a[1] * x + a[5] * y + a[9] * z + a[13];
      const az = a[2] * x + a[6] * y + a[10] * z + a[14];
      const bx = b[0] * x + b[4] * y + b[8] * z + b[12];
      const by = b[1] * x + b[5] * y + b[9] * z + b[13];
      const bz = b[2] * x + b[6] * y + b[10] * z + b[14];
      const cx = c[0] * x + c[4] * y + c[8] * z + c[12];
      const cy = c[1] * x + c[5] * y + c[9] * z + c[13];
      const cz = c[2] * x + c[6] * y + c[10] * z + c[14];
      output[offset] = ax * w0 + bx * w1 + cx * w2 + (addShell ? dragOffset[offset] : 0);
      output[offset + 1] = ay * w0 + by * w1 + cy * w2 + (addShell ? dragOffset[offset + 1] : 0);
      output[offset + 2] = az * w0 + bz * w1 + cz * w2 + (addShell ? dragOffset[offset + 2] : 0);
    }
  }

  // What the current geometry was built from.
  const builtFrom = new Float64Array(base.bones.length * 16);
  let builtDragged = true;

  function updateRig() {
    if (disposed) return;
    const matrices = computeBoneDeformationMatrices(bodyGroup, base);
    let dragged = false, moved = false;
    for (let i = 0; !dragged && i < dragOffset.length; i++) dragged = dragOffset[i] !== 0;
    matrices.forEach((matrix, m) => {
      for (let k = 0; k < 16; k++) {
        if (builtFrom[m * 16 + k] === matrix.elements[k]) continue;
        builtFrom[m * 16 + k] = matrix.elements[k];
        moved = true;
      }
    });
    // One more rebuild after a drag ends, to remove it from the mesh.
    if (!moved && !dragged && !builtDragged) return;
    builtDragged = dragged;
    deformBase(base.restPositions, skinOutput, matrices, false);
    deformBase(base.clothRest, clothOutput, matrices, true);
    skinGeometry.attributes.position.needsUpdate = true;
    clothGeometry.attributes.position.needsUpdate = true;
    computeNormals(skinGeometry);
    computeNormals(clothGeometry);
    skinGeometry.computeBoundingSphere();
    clothGeometry.computeBoundingSphere();
  }

  function snapshotIntegrity() {
    snapshots.push(integrity.context.getImageData(0, 0, integrity.canvas.width, integrity.canvas.height));
    if (snapshots.length > 12) snapshots.shift();
  }

  function tearAt(uv, amount = 1) {
    if (disposed) return false;
    snapshotIntegrity();
    const context = integrity.context;
    const width = integrity.canvas.width;
    const height = integrity.canvas.height;
    const x = Three.MathUtils.clamp(uv.x, 0, 1) * width;
    const y = (1 - Three.MathUtils.clamp(uv.y, 0, 1)) * height;
    const length = Three.MathUtils.clamp(18 + Math.abs(amount) * 48, 18, 72);
    const amplitude = Three.MathUtils.clamp(2 + Math.abs(amount) * 4, 2, 8);
    const seed = Math.floor((x * 17 + y * 31 + tearCount * 43) % 997);
    const random = n => {
      const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453;
      return value - Math.floor(value);
    };

    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = Three.MathUtils.clamp(5 + currentDenier * 0.075, 5, 13);
    context.beginPath();
    for (let step = 0; step <= 12; step++) {
      const t = step / 12;
      const px = x + (t - 0.5) * length;
      const py = y + Math.sin(t * Math.PI * 4 + seed) * amplitude
        + (random(step) - 0.5) * amplitude;
      if (step === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    }
    context.stroke();
    context.restore();
    integrity.texture.needsUpdate = true;
    holes.push({u: uv.x, v: uv.y, amount});
    tearCount++;
    clothMaterial.needsUpdate = true;
    return true;
  }

  function repair() {
    integrity.context.save();
    integrity.context.globalCompositeOperation = 'source-over';
    integrity.context.fillStyle = '#ffffff';
    integrity.context.fillRect(0, 0, integrity.canvas.width, integrity.canvas.height);
    integrity.context.restore();
    integrity.texture.needsUpdate = true;
    snapshots.length = 0;
    holes.length = 0;
    tearCount = 0;
  }

  function undo() {
    const image = snapshots.pop();
    if (!image) return false;
    integrity.context.putImageData(image, 0, 0);
    integrity.texture.needsUpdate = true;
    holes.pop();
    tearCount = Math.max(0, tearCount - 1);
    return true;
  }

  function begin(uv, localPoint) {
    if (disposed || !uv || !localPoint) return false;
    activeDrag = {
      uv: uv.clone ? uv.clone() : new Three.Vector2(uv.x, uv.y),
      origin: localPoint.clone(),
      current: localPoint.clone(),
      maximumDistance: 0
    };
    targetOffset.fill(0);
    return true;
  }

  function move(localPoint) {
    if (!activeDrag) return;
    activeDrag.current.copy(localPoint);
    const delta = localPoint.clone().sub(activeDrag.origin);
    activeDrag.maximumDistance = Math.max(activeDrag.maximumDistance, delta.length());
    loadLive = true;
    const radiusU = 0.043;
    const radiusV = 0.060;
    for (let index = 0; index < vertexCount; index++) {
      const u = uvAttribute.getX(index);
      const v = uvAttribute.getY(index);
      let du = Math.abs(u - activeDrag.uv.x);
      du = Math.min(du, 1 - du);
      const dv = v - activeDrag.uv.y;
      const influence = Math.exp(-((du / radiusU) ** 2 + (dv / radiusV) ** 2) * 1.7);
      const offset = index * 3;
      targetOffset[offset] = delta.x * influence * 0.72;
      targetOffset[offset + 1] = delta.y * influence * 0.72;
      targetOffset[offset + 2] = delta.z * influence * 0.72;
    }
  }

  function release({allowTear = true} = {}) {
    if (!activeDrag) return;
    if (allowTear && activeDrag.maximumDistance > 0.235) {
      tearAt(activeDrag.uv, activeDrag.maximumDistance);
    }
    activeDrag = null;
    targetOffset.fill(0);
  }

  function step(deltaSeconds) {
    if (disposed) return;
    const dt = Math.min(Math.max(deltaSeconds, 0), 0.04);
    const stiffness = Three.MathUtils.lerp(46, 112, Three.MathUtils.clamp(currentElasticity / 100, 0, 1));
    const damping = Math.exp(-dt * Three.MathUtils.lerp(7.5, 13.5, currentElasticity / 100));
    for (let index = 0; index < dragOffset.length; index++) {
      const acceleration = (targetOffset[index] - dragOffset[index]) * stiffness;
      dragVelocity[index] = (dragVelocity[index] + acceleration * dt) * damping;
      dragOffset[index] += dragVelocity[index] * dt;
    }
    if (!activeDrag && dt > 0) {
      let energy = 0;
      for (let index = 0; index < dragOffset.length; index++) energy += Math.abs(dragOffset[index]);
      if (energy < 0.0005) {
        dragOffset.fill(0);
        dragVelocity.fill(0);
        loadLive = false;
      }
    }
    updateRig();
  }

  /**
   * How far the dragged panel pushes into its supporting skin along each rest
   * normal. Returns null while the panel hangs free of the skin.
   */
  function skinLoad(target = new Float32Array(vertexCount)) {
    if (!loadLive) return null;
    const normal = skinGeometry.getAttribute('normal');
    for (let index = 0; index < vertexCount; index++) {
      const offset = index * 3;
      target[index] = Math.max(0, -(dragOffset[offset] * normal.getX(index)
        + dragOffset[offset + 1] * normal.getY(index)
        + dragOffset[offset + 2] * normal.getZ(index)));
    }
    return target;
  }

  function setElasticity(value) {
    currentElasticity = Three.MathUtils.clamp(Number(value) || 0, 0, 100);
  }

  function setDenier(value) {
    currentDenier = Three.MathUtils.clamp(Number(value) || 20, 5, 100);
    clothMaterial.opacity = Three.MathUtils.lerp(0.54, 0.82, currentDenier / 100);
    clothMaterial.userData.fabric.denier = currentDenier;
    clothMaterial.needsUpdate = true;
  }

  function reset() {
    activeDrag = null;
    dragOffset.fill(0);
    dragVelocity.fill(0);
    targetOffset.fill(0);
    loadLive = false;
    repair();
    updateRig();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    skin.removeFromParent();
    cloth.removeFromParent();
    skinGeometry.dispose();
    clothGeometry.dispose();
    for (const shell of shells) shell.geometry.dispose();
    skin.material.dispose();
    clothMaterial.dispose();
    integrity.texture.dispose();
  }

  updateRig();
  return {
    side,
    skin,
    cloth,
    material: clothMaterial,
    texture: integrity.texture,
    holes,
    begin,
    move,
    release,
    step,
    updateRig,
    skinLoad,
    tearAt,
    undo,
    repair,
    reset,
    setElasticity,
    setDenier,
    dispose,
    get tearCount() { return tearCount; },
    get pinned() { return activeDrag !== null; },
    get elasticity() { return currentElasticity; },
    get denier() { return currentDenier; }
  };
}

export function createHosieryPair(options) {
  const {rig} = options;
  const legs = [
    {side: -1, label: 'Left'},
    {side: 1, label: 'Right'}
  ].map(({side, label}) => {
    const hip = rig.jointRegistry.get(label + ' hip')?.pivot;
    const knee = rig.jointRegistry.get(label + ' knee')?.pivot;
    const ankle = rig.jointRegistry.get(label + ' ankle')?.pivot;
    if (!hip || !knee || !ankle) {
      throw new Error('The body rig is missing ' + label.toLowerCase() + ' hip/knee/ankle joints.');
    }
    const fit = options.fit?.[side < 0 ? 0 : 1];
    return createHosieryLeg({...options, side, hip, knee, ankle, fit});
  });

  return {
    legs,
    meshes: legs.flatMap(leg => [leg.skin, leg.cloth]),
    step(dt) { for (const leg of legs) leg.step(dt); },
    updateRig() { for (const leg of legs) leg.updateRig(); },
    repair() { for (const leg of legs) leg.repair(); },
    undo() { return legs.some(leg => leg.undo()); },
    reset() { for (const leg of legs) leg.reset(); },
    dispose() { for (const leg of legs) leg.dispose(); },
    setElasticity(value) { for (const leg of legs) leg.setElasticity(value); },
    setDenier(value) { for (const leg of legs) leg.setDenier(value); },
    get tearCount() { return legs.reduce((sum, leg) => sum + leg.tearCount, 0); }
  };
}
