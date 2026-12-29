// Procedural skin texture. It is sampled at each vertex's rest position, so it
// needs no UVs or image files and does not swim when the body is posed.

const NOISE = `
varying vec3 vRest;
float skinHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float skinNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(skinHash(i), skinHash(i + vec3(1,0,0)), f.x),
                 mix(skinHash(i + vec3(0,1,0)), skinHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(skinHash(i + vec3(0,0,1)), skinHash(i + vec3(1,0,1)), f.x),
                 mix(skinHash(i + vec3(0,1,1)), skinHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// Fades detail out once it is smaller than a pixel, to avoid shimmer.
float skinPores() {
  vec3 p = vRest * 38.0;
  float fade = 1.0 - smoothstep(0.4, 1.2, length(fwidth(p)));
  return (skinNoise(p) - 0.5) * fade;
}
`;

export function applySkinTexture(Three, material, root) {
  material.color.set(0xc89478);
  material.roughness = 0.62;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 restPosition;\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = restPosition;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float blotch = skinNoise(vRest * 3.0) - 0.5;
        float speckle = skinNoise(vRest * 14.0) - 0.5;
        diffuseColor.rgb *= vec3(1.0 + blotch * 0.16, 1.0 - blotch * 0.04, 1.0 - blotch * 0.07);
        diffuseColor.rgb *= 1.0 + speckle * 0.09 + skinPores() * 0.1;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + skinPores() * 0.3, 0.0, 1.0);`);
  };
  material.needsUpdate = true;

  // Call while the body is still in its rest pose.
  root.traverse((object) => {
    if (object.material !== material || object.geometry.getAttribute('restPosition')) return;
    const rest = new Three.Float32BufferAttribute(Float32Array.from(object.geometry.getAttribute('position').array), 3);
    object.geometry.setAttribute('restPosition', rest);
  });
}
