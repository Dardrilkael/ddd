// Nail shading, adapted from sleepy-character-lab lace.js (see
// THIRD_PARTY_NOTICES.md). The plates' uv is (across, along), along = 1 at the tip.
export function applyNailTexture(material) {
  material.color.set(0xffffff);
  material.roughness = 0.28;
  material.clearcoat = 0.45;
  material.clearcoatRoughness = 0.18;
  material.customProgramCacheKey = () => 'nail';
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vNail;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNail = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vNail;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float along = vNail.y, across = vNail.x * vNail.x;
        float tip = smoothstep(0.77, 0.83, along + 0.17 * across);
        float lunula = 1.0 - smoothstep(0.17, 0.27, along + 0.18 * across);
        // Colours in linear space: pink bed, pale half-moon, light free edge.
        vec3 nail = mix(vec3(0.66, 0.31, 0.26), vec3(0.78, 0.40, 0.34), along);
        nail = mix(nail, vec3(0.90, 0.66, 0.60), lunula);
        nail = mix(nail, vec3(0.80, 0.69, 0.58), tip);
        // Skin shades the nail at the cuticle and along both side folds.
        float fold = max(1.0 - smoothstep(0.0, 0.07, along), smoothstep(0.3, 0.62, across) * (1.0 - tip));
        diffuseColor.rgb *= mix(nail, vec3(0.34, 0.13, 0.09), 0.45 * fold);`);
  };
}
