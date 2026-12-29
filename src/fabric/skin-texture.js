// Procedural skin texture. It is sampled at each vertex's rest position, so it
// needs no UVs or image files and does not swim when the body is posed.

const NOISE = `
varying vec3 vRest;
varying vec4 vTone; // redness, dryness, sun, smoothness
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
      .replace('#include <common>', '#include <common>\nattribute vec3 restPosition;\nattribute vec4 skinTone;\nvarying vec3 vRest;\nvarying vec4 vTone;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = restPosition;\nvTone = skinTone;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float blotch = skinNoise(vRest * 3.0) - 0.5;
        float speckle = skinNoise(vRest * 14.0) - 0.5;
        diffuseColor.rgb *= vec3(1.0 + blotch * 0.16, 1.0 - blotch * 0.04, 1.0 - blotch * 0.07);
        diffuseColor.rgb *= 1.0 + speckle * (0.09 + vTone.y * 0.22) + skinPores() * (0.1 + vTone.y * 0.15);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.05, 0.76, 0.74), vTone.x);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.86, 0.76, 0.68), vTone.z);
        float freckle = smoothstep(0.72, 0.86, skinNoise(vRest * 24.0));
        diffuseColor.rgb *= 1.0 - freckle * vTone.z * vec3(0.18, 0.28, 0.32);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.09, 1.08, 1.07), vTone.w);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + skinPores() * 0.3 + vTone.y * 0.25 - vTone.w * 0.08, 0.0, 1.0);`);
  };
  material.needsUpdate = true;

  // Call while the body is still in its rest pose.
  root.updateMatrixWorld(true);
  const toBody = root.matrixWorld.clone().invert();
  root.traverse((object) => {
    if (object.material !== material || object.geometry.getAttribute('restPosition')) return;
    const geometry = object.geometry;
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const matrix = toBody.clone().multiply(object.matrixWorld);
    const normalMatrix = new Three.Matrix3().getNormalMatrix(matrix);
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const rest = new Float32Array(position.count * 3);
    const tone = new Float32Array(position.count * 4);
    const hand = object.name.includes('hand');
    const p = new Three.Vector3(), n = new Three.Vector3();
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(rest, i * 3);
      n.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
      tone.set(regionTone(p, n, hand), i * 4);
    }
    geometry.setAttribute('restPosition', new Three.BufferAttribute(rest, 3));
    geometry.setAttribute('skinTone', new Three.BufferAttribute(tone, 4));
  });
}

const clamp = (v) => Math.min(1, Math.max(0, v));
const step = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const spot = (d, radius) => Math.exp(-((d / radius) ** 2));

// Landmarks are in body space (z up, +y front) and match the default body.
// Returns [redness, dryness, sun, smoothness] for one surface point.
function regionTone(p, n, hand) {
  if (hand) {
    const palm = step(0.1, 0.7, -n.x * Math.sign(p.x));
    const tips = step(-0.95, -1.35, p.z);
    return [clamp(0.2 + 0.45 * palm + 0.35 * tips), 0.25 * (1 - palm), 0.3 * (1 - palm), 0.35 * palm];
  }
  const side = Math.abs(p.x), front = step(0, 0.6, n.y), back = step(0, 0.6, -n.y);
  const knee = spot(Math.hypot(side - 0.35, p.z + 2.38), 0.19) * front;
  const elbow = spot(Math.hypot(side - 0.93, p.z - 0.52), 0.18) * back;
  const foot = step(-4.15, -4.4, p.z);
  const sole = foot * step(0.3, 0.85, -n.z);
  const heelToe = foot * clamp(spot(p.y + 0.3, 0.2) + step(0.4, 0.65, p.y));
  const shin = step(-2.55, -2.9, p.z) * step(-4.1, -3.7, p.z) * front;
  const belly = spot(p.z - 0.2, 0.55) * spot(p.x, 0.45) * front;
  const sun = step(1.1, 1.8, p.z) * clamp(back + step(0.2, 0.8, n.z));
  return [
    clamp(0.8 * knee + 0.6 * elbow + 0.7 * sole + 0.5 * heelToe),
    clamp(knee + elbow + 0.22 * shin + 0.4 * sole),
    clamp(0.75 * sun),
    clamp(0.9 * belly + 0.5 * sole)
  ];
}
