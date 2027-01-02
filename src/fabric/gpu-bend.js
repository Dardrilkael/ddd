/**
 * The fast card mode: the dual quaternion blend of joints.js done while drawing,
 * on the fitting-pose meshes the soft skin already writes. It skips crease
 * smoothing and only rotates normals, so a raised shoulder shows a step.
 * gpu-pose.js is the slower mode that matches the processor.
 */
export function createGpuBend({THREE, bodyGroup, parts, boneIds, weights, bones}) {
  const uniforms = {
    uBoneQ: {value: bones.map(() => new THREE.Vector4(0, 0, 0, 1))},
    uBoneD: {value: bones.map(() => new THREE.Vector4())}
  };
  const HEADER = `
uniform vec4 uBoneQ[${bones.length}];
uniform vec4 uBoneD[${bones.length}];
attribute vec3 aBulge;
attribute vec4 aBone;
attribute vec4 aWeight;
vec4 poseQ;
vec4 poseD;
void blendBones() {
  poseQ = vec4(0.0);
  poseD = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    float w = aWeight[k];
    if (w == 0.0) continue;
    int bone = int(aBone[k] + 0.5);
    float s = dot(poseQ, uBoneQ[bone]) < 0.0 ? -w : w;
    poseQ += s * uBoneQ[bone];
    poseD += s * uBoneD[bone];
  }
  float size = length(poseQ);
  if (size > 1e-8) {
    poseQ /= size;
    poseD /= size;
  } else {
    poseQ = vec4(0.0, 0.0, 0.0, 1.0);
    poseD = vec4(0.0);
  }
}
vec3 turned(vec3 p) {
  vec3 t = 2.0 * cross(poseQ.xyz, p);
  return p + poseQ.w * t + cross(poseQ.xyz, t);
}
`;
  const materials = new Map();
  const materialFor = source => {
    if (!materials.has(source)) {
      const material = source.clone();
      material.onBeforeCompile = (shader, used) => {
        source.onBeforeCompile?.call(source, shader, used);
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + HEADER)
          .replace('#include <beginnormal_vertex>',
            'blendBones();\nvec3 objectNormal = turned(vec3(normal));')
          .replace('#include <begin_vertex>', 'vec3 transformed = turned(position + aBulge)\n'
            + '  + 2.0 * (poseQ.w * poseD.xyz - poseD.w * poseQ.xyz + cross(poseQ.xyz, poseD.xyz));');
      };
      material.customProgramCacheKey = () => (source.customProgramCacheKey?.call(source) ?? '') + '|gpu-bend';
      materials.set(source, {material, version: source.version});
    }
    return materials.get(source).material;
  };

  // The shadow pass needs the same bending, or it casts the standing body.
  const depth = new THREE.MeshDepthMaterial({depthPacking: THREE.RGBADepthPacking});
  depth.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + HEADER)
      .replace('#include <begin_vertex>', 'blendBones();\nvec3 transformed = turned(position + aBulge)\n'
        + '  + 2.0 * (poseQ.w * poseD.xyz - poseD.w * poseQ.xyz + cross(poseQ.xyz, poseD.xyz));');
  };
  depth.customProgramCacheKey = () => 'gpu-bend-depth';

  const items = parts.map(({source, weld}) => {
    const geometry = new THREE.BufferGeometry(), from = source.geometry;
    // Shared with the source mesh, so soft-skin updates need no copying.
    for (const [name, attribute] of Object.entries(from.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(from.index);
    for (const group of from.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    // The leg skin hides its own foot this way, under the detailed foot mesh.
    geometry.setDrawRange(from.drawRange.start, from.drawRange.count);
    const bone = new Float32Array(weld.length * 4), weight = new Float32Array(weld.length * 4);
    weld.forEach((w, i) => {
      for (let k = 0; k < 4; k++) { bone[i * 4 + k] = boneIds[w * 4 + k]; weight[i * 4 + k] = weights[w * 4 + k]; }
    });
    const bulge = new THREE.BufferAttribute(new Float32Array(weld.length * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aBone', new THREE.BufferAttribute(bone, 4));
    geometry.setAttribute('aWeight', new THREE.BufferAttribute(weight, 4));
    geometry.setAttribute('aBulge', bulge);
    const material = Array.isArray(source.material)
      ? source.material.map(materialFor) : materialFor(source.material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = source.name + ' (gpu posed)';
    mesh.frustumCulled = false;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.customDepthMaterial = depth;
    mesh.visible = false;
    bodyGroup.add(mesh);
    return {mesh, weld, bulge};
  });

  return {
    meshes: items.map(item => item.mesh),
    /** visible(k) says whether part k is drawn; null hides everything. */
    show(visible) {
      items.forEach(({mesh}, k) => { mesh.visible = Boolean(visible?.(k)); });
    },
    /** offsets: rest-space shape changes of every welded vertex. */
    update(offsets) {
      for (const [source, copy] of materials) {
        copy.material.color.copy(source.color);
        copy.material.roughness = source.roughness;
        if (copy.version === source.version) continue;
        copy.version = source.version;
        copy.material.needsUpdate = true;
      }
      bones.forEach(({q, t}, b) => {
        uniforms.uBoneQ.value[b].set(q.x, q.y, q.z, q.w);
        uniforms.uBoneD.value[b].set(
          0.5 * (t.x * q.w + t.y * q.z - t.z * q.y),
          0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x),
          0.5 * (t.x * q.y - t.y * q.x + t.z * q.w),
          -0.5 * (t.x * q.x + t.y * q.y + t.z * q.z));
      });
      for (const {weld, bulge} of items) {
        const out = bulge.array;
        for (let i = 0; i < weld.length; i++) {
          const o = weld[i] * 3;
          out[i * 3] = offsets[o]; out[i * 3 + 1] = offsets[o + 1]; out[i * 3 + 2] = offsets[o + 2];
        }
        bulge.needsUpdate = true;
      }
    }
  };
}
