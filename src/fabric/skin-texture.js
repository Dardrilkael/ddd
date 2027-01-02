import {buildAtlas, drawTemplate, project, PARTS, SIZE} from './uv-atlas.js';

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

const GENERATED = `
        float blotch = skinNoise(vRest * 3.0) - 0.5;
        float speckle = skinNoise(vRest * 14.0) - 0.5;
        float flush = skinNoise(vRest * 7.0) - 0.5;
        diffuseColor.rgb *= 1.0 + mottling * (blotch * vec3(0.16, -0.04, -0.07) + flush * vec3(0.05, -0.05, -0.03));
        diffuseColor.rgb *= 1.0 + speckle * (0.09 * mottling + vTone.y * 0.22) + skinPores() * (0.1 + vTone.y * 0.15);
        // Small soft sun spots, faded out before they get finer than a pixel.
        float spotFade = 1.0 - smoothstep(0.3, 0.9, length(fwidth(vRest * 70.0)));
        float freckle = smoothstep(0.68, 0.94, skinNoise(vRest * 70.0)) * spotFade;
        diffuseColor.rgb *= 1.0 - freckle * vTone.z * sunSpots * vec3(0.18, 0.28, 0.32);`;

// A loaded image is projected from three sides, so the body needs no UVs.
const IMAGE = `
uniform sampler2D skinMap;
uniform float skinScale;
vec3 skinImage() {
  vec3 n = normalize(cross(dFdx(vRest), dFdy(vRest)));
  vec3 w = pow(abs(n), vec3(4.0));
  vec3 p = vRest * skinScale;
  return (texture2D(skinMap, p.yz).rgb * w.x + texture2D(skinMap, p.xz).rgb * w.y
    + texture2D(skinMap, p.xy).rgb * w.z) / (w.x + w.y + w.z);
}
`;

// One painted image, mapped through the islands in uv-atlas.js.
const FULL = `
uniform sampler2D skinMap;
uniform vec4 islandRect[${PARTS}];
uniform vec4 islandCentre[${PARTS}]; // w: flat
uniform vec4 islandAxis[${PARTS}];   // w: tMin
uniform vec4 islandSide[${PARTS}];   // w: uMin
uniform vec4 islandFront[${PARTS}];  // w: width
uniform float islandTall[${PARTS}];  // height in scene units
flat varying float vPart;
vec3 skinImage() {
  int i = int(vPart + 0.5);
  vec3 d = vRest - islandCentre[i].xyz;
  float u = islandCentre[i].w > 0.5
    ? (dot(d, islandSide[i].xyz) - islandSide[i].w) / islandFront[i].w
    : atan(dot(d, islandSide[i].xyz), dot(d, islandFront[i].xyz)) / 6.2831853 + 0.5;
  float v = (dot(d, islandAxis[i].xyz) - islandAxis[i].w) / islandTall[i];
  vec4 r = islandRect[i];
  return texture2D(skinMap, vec2(r.x + clamp(u, 0.0, 1.0) * r.z, 1.0 - r.y - (1.0 - clamp(v, 0.0, 1.0)) * r.w)).rgb;
}
`;

// Veins on the back of the hand, in hand template units: x across, y from the
// wrist (0) down to the knuckles (-2.3). handVein.z is 0 off the back of a hand.
const VEINS = `
uniform float veins;
varying vec3 vVein;
float skinVeinLine(float wristX, float knuckleX, float phase) {
  float y = vVein.y;
  float x = mix(wristX, knuckleX, smoothstep(0.0, 1.0, -y / 2.2))
    + 0.07 * sin(3.6 * y + phase) + 0.025 * sin(9.0 * y + 2.0 * phase);
  float d = (vVein.x - x) / 0.05;
  return exp(-d * d);
}
float skinVeins() {
  float along = smoothstep(0.2, -0.5, vVein.y) * smoothstep(-2.25, -1.6, vVein.y);
  float lines = skinVeinLine(-0.2, -0.49, 0.4) + 0.8 * skinVeinLine(0.02, 0.11, 2.1)
    + 0.65 * skinVeinLine(0.24, 0.66, 4.0);
  return min(lines, 1.0) * along * vVein.z;
}
`;

// Pores as relief: the noise is read as a height and tilts the normal, so the
// light picks it up. Each size fades out once it is too fine for the screen.
const RELIEF = `
uniform float poreRelief;
float skinHeight(float frequency) {
  vec3 p = vRest * frequency;
  return skinNoise(p) * (1.0 - smoothstep(0.5, 1.3, length(fwidth(p))));
}
vec3 skinBump(vec3 n) {
  float height = poreRelief * (0.0008 * skinHeight(90.0) + 0.0009 * skinHeight(38.0));
  height += veins * 0.002 * skinVeins();\n  height += nippleHeight();
  vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
  vec3 r1 = cross(dy, n), r2 = cross(n, dx);
  float det = dot(dx, r1);
  return normalize(abs(det) * n - sign(det) * (dFdx(height) * r1 + dFdy(height) * r2));
}
`;

// Finger joint creases, adapted from sleepy-character-lab lace.js (see
// THIRD_PARTY_NOTICES.md). detail comes from bindHand: gate, signed distance to
// the two bend joints (hand template units) and palm/back side. Meshes without
// it read (0,0,0,1), so the gate is zero and nothing changes.
const CREASES = `
uniform float creaseStrength;
varying vec4 vJoint;
float skinGauss(float a) { return exp(-a * a); }
void applyCreases(inout vec3 color) {
  // Area now against area at rest: folds fade when stretched, gather when squeezed.
  vec3 view = -vViewPosition;
  float area = length(cross(dFdx(view), dFdy(view)));
  float restArea = length(cross(dFdx(vRest), dFdy(vRest)));
  float strain = clamp(area / max(restArea, 1e-12) - 1.0, -0.53, 0.53);
  float dist = abs(vJoint.y) < abs(vJoint.z) ? vJoint.y : vJoint.z;
  float knuckle = dist + 0.009 * (skinNoise(vRest * 40.0) - 0.5) + 0.007 * sin(70.0 * vRest.x);
  float width = 0.02 + 0.34 * min(fwidth(knuckle), 0.04);
  float crease = (skinGauss(knuckle / width) + 0.46 * skinGauss((knuckle - 0.041) / width)
    + 0.29 * skinGauss((knuckle + 0.038) / width)) * 0.02 / width;
  float ridge = skinGauss((knuckle + 0.017) / width);
  float side = smoothstep(0.3, 0.91, abs(vJoint.w));
  float amount = vJoint.x * creaseStrength;
  color *= 1.0 + amount * side * (1.0 - 1.18 * strain) * (0.12 * ridge - 0.34 * crease);
  color *= 1.0 - amount * skinGauss(dist / 0.16) * vec3(0.0, 0.13, 0.09);
}
`;

const NIPPLES = `
uniform float nippleDetail;
varying vec3 vNipple;

// Normalized rest-space coordinates produce a soft, irregular pigment edge;
// a small central height field gives the papilla readable form under light.
float nippleRadius() {
  vec2 uv = vec2(vNipple.x / 0.105, vNipple.y / 0.085);
  float edgeNoise = (skinNoise(vec3(uv * 5.5, 2.7)) - 0.5) * 0.055;
  return length(uv) + edgeNoise;
}
float nippleHeight() {
  vec2 uv = vec2(vNipple.x / 0.105, vNipple.y / 0.085);
  float d2 = dot(uv, uv);
  float mound = exp(-d2 * 1.65);
  float papilla = exp(-d2 * 19.0);
  return nippleDetail * vNipple.z * (0.0015 * mound + 0.00055 * papilla);
}
void applyNippleDetail(inout vec3 color) {
  float d = nippleRadius();
  float front = vNipple.z;
  float areola = 1.0 - smoothstep(0.60, 1.04, d);
  float pigmentHalo = exp(-d * d * 0.9) * 0.24;
  float papilla = 1.0 - smoothstep(0.16, 0.38, d);
  float rim = exp(-pow((d - 0.62) / 0.12, 2.0));
  float grain = skinNoise(vec3(vNipple.xy * 155.0, 5.3)) - 0.5;
  float glands = smoothstep(0.83, 0.98, skinNoise(vec3(vNipple.xy * 230.0, 11.7)));
  float strength = clamp(nippleDetail, 0.0, 2.0) * front;
  color *= 1.0 - strength * areola * vec3(0.18, 0.30, 0.34);
  color *= 1.0 - strength * pigmentHalo * vec3(0.10, 0.19, 0.22);
  color *= 1.0 - strength * papilla * vec3(0.08, 0.16, 0.18);
  color *= 1.0 + strength * rim * vec3(0.018, 0.012, 0.008);
  color *= 1.0 + strength * areola * grain * vec3(0.035, 0.027, 0.025);
  color *= 1.0 - strength * areola * glands * 0.035;
}
`;

// Light scatters under skin, so it wraps a little past the edge of the shadow,
// and red travels furthest. Added on top of the ordinary diffuse light.
const DIRECT_DIFFUSE = 'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );';
const SCATTER = `
  vec3 wrap = vec3(0.14, 0.1, 0.08);
  float facing = dot(geometryNormal, directLight.direction);
  vec3 scatter = clamp((facing + wrap) / (1.0 + wrap), 0.0, 1.0) - clamp(facing, 0.0, 1.0) * (1.0 - 0.5 * wrap);
  reflectedLight.directDiffuse += max(scatter, 0.0) * directLight.color * BRDF_Lambert( material.diffuseColor );`;

const MAX_MARKS = 128;
const MARKS = `
uniform vec4 marks[${MAX_MARKS}];
uniform vec3 markColors[${MAX_MARKS}];
uniform int markCount;
`;

/** The values that make up one saved skin. */
export const SKIN_DEFAULTS = Object.freeze(
  {tone: '#cf9a80', roughness: 0.52, redness: 0.9, mottling: 0.42, poreRelief: 0.7,
    joints: 0.2, palms: 0.5, veins: 0.2, sunSpots: 0.06, creases: 1, nipples: 1});
const SKIN_RANGES = {roughness: [0.35, 0.9], redness: [0, 2], mottling: [0, 2], poreRelief: [0, 2], veins: [0, 2], joints: [0, 2], palms: [0, 2], sunSpots: [0, 1], creases: [0, 2], nipples: [0, 2]};

/** Makes a complete, in-range skin from loaded data; unknown or bad values keep the default. */
export function readSkinSettings(data) {
  const result = {...SKIN_DEFAULTS};
  if (/^#[0-9a-f]{6}$/i.test(data?.tone)) result.tone = data.tone.toLowerCase();
  for (const [name, [low, high]] of Object.entries(SKIN_RANGES)) {
    if (Number.isFinite(data?.[name])) result[name] = Math.min(high, Math.max(low, data[name]));
  }
  return result;
}

/** Finds the most forward chest-surface vertex on each side in body space. */
export function findNippleCenters(Three, root, material, toBody) {
  const centers = [
    new Three.Vector3(0, -1e3, 0),
    new Three.Vector3(0, -1e3, 0)
  ];
  const point = new Three.Vector3();
  root.traverse(object => {
    if (object.material !== material) return;
    const position = object.geometry.getAttribute('position');
    if (!position) return;
    const matrix = toBody.clone().multiply(object.matrixWorld);
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(matrix);
      const reach = Math.abs(point.x);
      if (reach <= 0.12 || reach >= 0.7 || point.z <= 0.3 || point.z >= 1.4 || point.y <= 0) continue;
      const center = centers[point.x < 0 ? 0 : 1];
      if (point.y > center.y) center.copy(point);
    }
  });
  return centers;
}

export function applySkinTexture(Three, material, root) {
  const settings = {...SKIN_DEFAULTS};
  material.color.set(settings.tone);
  material.roughness = settings.roughness;
  // Only the selected variant is compiled, so the other one costs nothing per frame.
  let image = null, full = false;
  const scale = {value: 1};
  const creaseStrength = {value: settings.creases};
  const sunSpots = {value: settings.sunSpots};
  const redness = {value: settings.redness};
  const mottling = {value: settings.mottling};
  const poreRelief = {value: settings.poreRelief};
  const veins = {value: settings.veins};
  const joints = {value: settings.joints};
  const palms = {value: settings.palms};
  const nippleDetail = {value: settings.nipples};
  const makeupStrength = {value: 1};
  // Marks are points in body space, so they never stretch and stay put when posed.
  const marks = {value: Array.from({length: MAX_MARKS}, () => new Three.Vector4())};
  const markColors = {value: Array.from({length: MAX_MARKS}, () => new Three.Color())};
  const markCount = {value: 0};
  material.customProgramCacheKey = () => image ? (full ? 'skin-full' : 'skin-image') : 'skin-procedural';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {marks, markColors, markCount, creaseStrength, sunSpots, redness, mottling, poreRelief, veins, joints, palms, nippleDetail, makeupStrength});
    if (image) {
      shader.uniforms.skinMap = {value: image};
      shader.uniforms.skinScale = scale;
    }
    if (image && full) {
      Object.assign(shader.uniforms, atlasUniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float skinPart;\nflat varying float vPart;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPart = skinPart;');
    }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 restPosition;\nattribute vec4 skinTone;\nattribute vec4 detail;\nattribute vec3 handVein;\nattribute vec2 skinZone;\nattribute vec3 skinNipple;\nattribute vec3 makeup;\nvarying vec3 vMakeup;\nvarying vec2 vZone;\nvarying vec3 vVein;\nvarying vec4 vJoint;\nvarying vec3 vRest;\nvarying vec4 vTone;\nvarying vec3 vNipple;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = restPosition;\nvTone = skinTone;\nvJoint = detail;\nvVein = handVein;\nvZone = skinZone;\nvNipple = skinNipple;\nvMakeup = makeup;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_physical_pars_fragment>',
        Three.ShaderChunk.lights_physical_pars_fragment.replace(DIRECT_DIFFUSE, DIRECT_DIFFUSE + SCATTER))
      .replace('#include <common>', `#include <common>\n${NOISE}\n${NIPPLES}\nuniform float sunSpots;\nuniform float redness;\nuniform float mottling;\nuniform float joints;\nuniform float palms;\nuniform float makeupStrength;\nvarying vec3 vMakeup;\nvarying vec2 vZone;${VEINS}${RELIEF}${CREASES}${MARKS}${image ? (full ? FULL : IMAGE) : ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${image ? 'diffuseColor.rgb *= skinImage();' : GENERATED}
        ${image && full ? '' : `diffuseColor.rgb *= mix(vec3(1.0), vec3(1.05, 0.76, 0.74), clamp(vTone.x * redness, 0.0, 1.0));
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.86, 0.76, 0.68), vTone.z);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.09, 1.08, 1.07), vTone.w);`}
        diffuseColor.rgb *= 1.0 - min(veins * skinVeins(), 1.3) * vec3(0.17, 0.07, 0.02);
        // Knees and elbows darken; palms and soles turn paler and pinker.
        diffuseColor.rgb *= 1.0 - min(vZone.x * joints, 1.5) * vec3(0.14, 0.25, 0.27);
        diffuseColor.rgb *= 1.0 + min(vZone.y * palms, 1.5) * vec3(0.16, 0.07, 0.06);
        applyCreases(diffuseColor.rgb);
        applyNippleDetail(diffuseColor.rgb);
        vec3 paint = clamp(vMakeup * makeupStrength, 0.0, 1.0);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.86, 0.48, 0.56), paint.x);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.03, 0.82, 0.82), paint.y * 0.7);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.76, 0.64, 0.6), paint.z * 0.6);`)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = skinBump(normal);')
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        for (int i = 0; i < ${MAX_MARKS}; i++) {
          if (i >= markCount) break;
          if (distance(vRest, marks[i].xyz) < marks[i].w) gl_FragColor.rgb = markColors[i];
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + skinPores() * 0.08 + vTone.y * 0.25 - vTone.w * 0.03
          + (1.0 - smoothstep(0.45, 1.0, nippleRadius())) * vNipple.z * nippleDetail * 0.035, roughnessFactor - 0.04, 1.0);
        roughnessFactor -= 0.18 * clamp(vMakeup.x * makeupStrength, 0.0, 1.0);`);
  };
  material.needsUpdate = true;

  // Call while the body is still in its rest pose.
  root.updateMatrixWorld(true);
  const toBody = root.matrixWorld.clone().invert();
  const nippleCenters = findNippleCenters(Three, root, material, toBody);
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
    const vein = new Float32Array(position.count * 3);
    const zone = new Float32Array(position.count * 2);
    const nipple = new Float32Array(position.count * 3);
    const hand = object.name.includes('hand');
    const p = new Three.Vector3(), n = new Three.Vector3();
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(rest, i * 3);
      n.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
      // The hand is still in its own template space here, before any posing.
      if (hand) vein.set([position.getX(i), position.getY(i), step(0.2, 0.75, normal.getZ(i))], i * 3);
      // Hand colour fades in below the wrist, so it meets the forearm's tone.
      const fade = hand ? step(0.42, -1.6, position.getY(i)) : 1;
      tone.set(regionTone(p, n, hand).map(value => value * fade), i * 4);
      zone.set(regionZones(p, n, hand, normal.getZ(i)).map(value => value * fade), i * 2);
      const nippleCenter = nippleCenters[p.x < 0 ? 0 : 1];
      if (nippleCenter.y > -999) {
        nipple.set([
          p.x - nippleCenter.x,
          p.z - nippleCenter.z,
          step(0.08, 0.65, n.y)
        ], i * 3);
      } else {
        nipple.set([1e3, 1e3, 0], i * 3);
      }
    }
    geometry.setAttribute('restPosition', new Three.BufferAttribute(rest, 3));
    geometry.setAttribute('handVein', new Three.BufferAttribute(vein, 3));
    geometry.setAttribute('skinZone', new Three.BufferAttribute(zone, 2));
    geometry.setAttribute('skinNipple', new Three.BufferAttribute(nipple, 3));
    geometry.setAttribute('skinTone', new Three.BufferAttribute(tone, 4));
  });

  const meshes = [];
  root.traverse(o => { if (o.material === material && o.geometry.getAttribute('restPosition')) meshes.push(o); });
  const islands = buildAtlas(Three, meshes);
  const vec = (v, w) => new Three.Vector4(v.x, v.y, v.z, w);
  const atlasUniforms = {
    islandRect: {value: islands.map(i => new Three.Vector4(...i.rect.map(v => v / SIZE)))},
    islandCentre: {value: islands.map(i => vec(i.centre, i.flat ? 1 : 0))},
    islandAxis: {value: islands.map(i => vec(i.axis, i.tMin))},
    islandSide: {value: islands.map(i => vec(i.side, i.uMin))},
    islandFront: {value: islands.map(i => vec(i.front, i.width))},
    islandTall: {value: islands.map(i => i.height)}
  };

  let canvas = null;
  /** Paints on the unwrapped image; `from` is an optional image to start with. */
  function startPaint(from) {
    if (!canvas) canvas = drawTemplate(Three, meshes, islands);
    // A newly loaded file replaces what was on the canvas.
    if (from && from !== canvas) canvas.getContext('2d').drawImage(from, 0, 0, SIZE, SIZE);
  }
  /** point is in body space, part is the island of the triangle that was hit. */
  function paintAt(point, part, radius, color) {
    const island = islands[part], [x, y, w, h] = island.rect;
    const [u, v] = project(island, point);
    const rx = radius * w / island.width, ry = radius * h / island.height;
    const paint = canvas.getContext('2d');
    paint.save();
    paint.beginPath(); paint.rect(x, y, w, h); paint.clip();
    paint.fillStyle = color;
    // An unrolled island continues on its other edge.
    for (const shift of island.flat ? [0] : [-1, 0, 1]) {
      paint.beginPath();
      paint.ellipse(x + (u + shift) * w, y + (1 - v) * h, rx, ry, 0, 0, 2 * Math.PI);
      paint.fill();
    }
    paint.restore();
  }

  return {
    startPaint,
    paintAt,
    canvas: () => canvas,
    /** Point is in body space. Returns false when all marks are used. */
    addMark(point, radius, color) {
      if (markCount.value >= MAX_MARKS) return false;
      marks.value[markCount.value].set(point.x, point.y, point.z, radius);
      markColors.value[markCount.value].set(color);
      markCount.value++;
      return true;
    },
    undoMark() { markCount.value = Math.max(0, markCount.value - 1); },
    clearMarks() { markCount.value = 0; },
    listMarks: () => marks.value.slice(0, markCount.value).map((m, i) => ({
      x: +m.x.toFixed(3), y: +m.y.toFixed(3), z: +m.z.toFixed(3),
      radius: m.w, color: '#' + markColors.value[i].getHexString()
    })),
    /** Pass a loaded texture to use it, or null for the generated skin. */
    setImage(texture, wholeBody = false) {
      image?.dispose();
      image = texture;
      full = wholeBody;
      if (image) {
        image.wrapS = image.wrapT = full ? Three.ClampToEdgeWrapping : Three.RepeatWrapping;
        image.colorSpace = Three.SRGBColorSpace;
        if (full) {
          image.generateMipmaps = false;
          image.minFilter = Three.LinearFilter;
        }
        image.needsUpdate = true;
      }
      material.color.set(image ? 0xffffff : settings.tone);
      material.needsUpdate = true;
    },
    // Export the current painted atlas; fall back to a clean UV layout before painting starts.
    template: () => canvas ?? drawTemplate(Three, meshes, islands),
    getSettings: () => ({...settings}),
    /** Changes any of the skin values; the ones left out stay as they are. */
    setSettings(changes) {
      Object.assign(settings, readSkinSettings({...settings, ...changes}));
      // An image brings its own colour, so the tone waits for the generated skin.
      if (!image) material.color.set(settings.tone);
      material.roughness = settings.roughness;
      redness.value = settings.redness;
      mottling.value = settings.mottling;
      poreRelief.value = settings.poreRelief;
      veins.value = settings.veins;
      joints.value = settings.joints;
      palms.value = settings.palms;
      nippleDetail.value = settings.nipples;
      sunSpots.value = settings.sunSpots;
      creaseStrength.value = settings.creases;
    },
    /** Lip colour, blush and eye shading: 0 none, 1 as designed. */
    setMakeup(value) { makeupStrength.value = value; },
    /** Image repeats per scene unit. */
    setScale(value) { scale.value = value; }
  };
}

const clamp = (v) => Math.min(1, Math.max(0, v));
const step = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const spot = (d, radius) => Math.exp(-((d / radius) ** 2));

// Landmarks are in body space (z up, +y front) and match the default body.
// Returns [redness, dryness, sun, smoothness] for one surface point.
/** Weights for the adjustable areas: [knees and elbows, palms and soles]. */
function regionZones(p, n, hand, templateNormalZ) {
  // A hand is still in template space, where the palm faces -z.
  if (hand) return [0, step(-0.1, -0.6, templateNormalZ)];
  const side = Math.abs(p.x);
  const knee = spot(Math.hypot(side - 0.35, p.z + 2.38), 0.19) * step(0, 0.6, n.y);
  const elbow = spot(Math.hypot(side - 0.93, p.z - 0.52), 0.18) * step(0, 0.6, -n.y);
  return [clamp(knee + elbow), step(-4.15, -4.4, p.z) * step(0.3, 0.85, -n.z)];
}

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
