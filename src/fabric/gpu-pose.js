/**
 * Joint posing executed in WebGL2 passes: dual-quaternion bending, the same
 * crease relaxation as joints.js, detail and soft-skin offsets, bridge tying,
 * and deformed normals. The source material shader is still compiled first,
 * preserving the live procedural/image/atlas skin pipeline.
 */
const WIDTH = 1024;

export function createGpuPose({THREE, renderer, bodyGroup, parts, bones, data}) {
  const {count, rest, restNormal, detail, mask, bent, boneIds, weights,
    neighbours, faces, ties, iterations} = data;
  // AMD's ANGLE D3D11 compiler can miscompile loops whose bound comes from a
  // texture fetch. Use a compile-time bound while retaining the same CSR data.
  let maxNeighbors = 1;
  for (const list of neighbours) maxNeighbors = Math.max(maxNeighbors, list?.length ?? 0);
  const rows = size => Math.max(1, Math.ceil(size / WIDTH));
  const texture = (size, fill) => {
    const height = rows(size);
    const array = new Float32Array(WIDTH * height * 4);
    for (let i = 0; i < size; i++) fill(array, i * 4, i);
    const map = new THREE.DataTexture(array, WIDTH, height, THREE.RGBAFormat, THREE.FloatType);
    map.minFilter = THREE.NearestFilter;
    map.magFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    map.needsUpdate = true;
    return map;
  };
  const xyz = (source, w) => (out, o, i) => {
    out[o] = source[i * 3];
    out[o + 1] = source[i * 3 + 1];
    out[o + 2] = source[i * 3 + 2];
    out[o + 3] = w?.(i) ?? 0;
  };
  const four = source => (out, o, i) => {
    for (let k = 0; k < 4; k++) out[o + k] = source[i * 4 + k];
  };
  // Variable-length adjacency, face and tie lists are packed into flat textures.
  const lists = perVertex => {
    const flat = [], head = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const list = perVertex[i];
      head[i * 2] = flat.length;
      head[i * 2 + 1] = list?.length ?? 0;
      if (list) for (const entry of list) flat.push(entry);
    }
    return {
      head,
      flat: texture(flat.length, (out, o, i) => {
        out[o] = flat[i][0];
        out[o + 1] = flat[i][1] ?? 0;
      })
    };
  };

  const near = lists(neighbours), around = lists(faces), tied = lists(ties);
  const constant = {
    uRest: texture(count, xyz(rest, i => mask[i])),
    uDetail: texture(count, xyz(detail, i => bent[i])),
    uRestNormal: texture(count, xyz(restNormal)),
    uBoneId: texture(count, four(boneIds)),
    uWeight: texture(count, four(weights)),
    uRanges: texture(count, (out, o, i) => {
      out[o] = near.head[i * 2];
      out[o + 1] = near.head[i * 2 + 1];
      out[o + 2] = around.head[i * 2];
      out[o + 3] = around.head[i * 2 + 1];
    }),
    uTieRange: texture(count, (out, o, i) => {
      out[o] = tied.head[i * 2];
      out[o + 1] = tied.head[i * 2 + 1];
    }),
    uNear: near.flat,
    uFaces: around.flat,
    uTies: tied.flat
  };
  const offsets = texture(count, () => {});
  const touch = texture(count, () => {});
  const target = () => new THREE.WebGLRenderTarget(WIDTH, rows(count), {
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false
  });
  const rotation = target(), bend = target(), mushA = target(), mushB = target();
  const combined = target(), posed = target(), normals = target();

  const uniforms = {
    uBoneQ: {value: bones.map(() => new THREE.Vector4(0, 0, 0, 1))},
    uBoneD: {value: bones.map(() => new THREE.Vector4())}
  };
  const COMMON = "precision highp float;\n"
    + "precision highp int;\n"
    + "precision highp sampler2D;\n"
    + "out vec4 result;\n"
    + "ivec2 cell(int i) { return ivec2(i % " + WIDTH + ", i / " + WIDTH + "); }\n"
    + "vec4 at(sampler2D map, int i) { return texelFetch(map, cell(i), 0); }\n"
    + "int self() { return int(gl_FragCoord.x) + int(gl_FragCoord.y) * " + WIDTH + "; }\n"
    + "vec3 turned(vec4 q, vec3 p) {\n"
    + "  vec3 t = 2.0 * cross(q.xyz, p);\n"
    + "  return p + q.w * t + cross(q.xyz, t);\n"
    + "}\n";
  const BLEND = "\nuniform vec4 uBoneQ[" + bones.length + "];\n"
    + "uniform vec4 uBoneD[" + bones.length + "];\n"
    + "uniform sampler2D uBoneId, uWeight;\n"
    + "void blend(int i, out vec4 q, out vec4 d) {\n"
    + "  vec4 ids = at(uBoneId, i), shares = at(uWeight, i);\n"
    + "  q = vec4(0.0); d = vec4(0.0);\n"
    + "  for (int k = 0; k < 4; k++) {\n"
    + "    float w = shares[k]; if (w == 0.0) continue;\n"
    + "    int bone = int(ids[k] + 0.5);\n"
    + "    float s = dot(q, uBoneQ[bone]) < 0.0 ? -w : w;\n"
    + "    q += s * uBoneQ[bone]; d += s * uBoneD[bone];\n"
    + "  }\n"
    + "  float size = length(q);\n"
    + "  if (size > 1e-8) { q /= size; d /= size; }\n"
    + "  else { q = vec4(0.0, 0.0, 0.0, 1.0); d = vec4(0.0); }\n"
    + "}\n";

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute("position",
    new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const scene = new THREE.Scene();
  const quad = new THREE.Mesh(triangle);
  quad.frustumCulled = false;
  scene.add(quad);
  const pass = (inputs, body, shared = {}) => new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      ...shared,
      ...Object.fromEntries(inputs.map(name => [name, {value: constant[name] ?? null}]))
    },
    vertexShader: "in vec3 position;\nvoid main() { gl_Position = vec4(position, 1.0); }",
    fragmentShader: COMMON + body
  });

  const rotate = pass(["uBoneId", "uWeight"], BLEND
    + "\nvoid main() { vec4 q, d; blend(self(), q, d); result = q; }\n", uniforms);
  const bendPass = pass(["uBoneId", "uWeight", "uRest", "uOffsets"], BLEND
    + "\nuniform sampler2D uRest, uOffsets;\n"
    + "void main() {\n"
    + "  int i = self(); vec4 q, d; blend(i, q, d);\n"
    + "  vec3 p = turned(q, at(uRest, i).xyz + at(uOffsets, i).xyz);\n"
    + "  result = vec4(p + 2.0 * (q.w * d.xyz - d.w * q.xyz + cross(q.xyz, d.xyz)), 1.0);\n"
    + "}\n", uniforms);
  const smooth = pass(["uRanges", "uNear", "uFrom"],
    "uniform sampler2D uRanges, uNear, uFrom;\n"
    + "void main() {\n"
    + "  int i = self(); vec4 range = at(uRanges, i);\n"
    + "  int first = int(range.x), size = int(range.y);\n"
    + "  if (size == 0) { result = at(uFrom, i); return; }\n"
    + "  vec3 sum = vec3(0.0);\n"
    + "  for (int k = 0; k < " + maxNeighbors + "; k++) {\n"
    + "    if (k < size) {\n"
    + "      int neighbor = int(at(uNear, first + k).x + 0.5);\n"
    + "      sum += at(uFrom, neighbor).xyz;\n"
    + "    }\n"
    + "  }\n"
    + "  result = vec4(sum / float(size), 1.0);\n"
    + "}\n");
  const relaxProbe = pass(["uRanges", "uNear", "uFrom"],
    "uniform sampler2D uRanges, uNear, uFrom;\n"
    + "uniform int uProbeVertex;\n"
    + "void main() {\n"
    + "  int x = int(gl_FragCoord.x);\n"
    + "  vec4 range = at(uRanges, uProbeVertex);\n"
    + "  int first = int(range.x), size = int(range.y);\n"
    + "  if (x == 0) { result = range; return; }\n"
    + "  if (x <= 6) { result = x <= size ? at(uNear, first + x - 1) : vec4(0.0); return; }\n"
    + "  int slot = x - 7;\n"
    + "  if (slot < size) { int j = int(at(uNear, first + slot).x); result = at(uFrom, j); }\n"
    + "  else { result = vec4(0.0); }\n"
    + "}\n", {uProbeVertex: {value: 0}});
  const relaxProbeTarget = new THREE.WebGLRenderTarget(WIDTH, 1, {
    type: THREE.FloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false
  });

  const combine = pass(["uRest", "uDetail", "uBend", "uMush", "uTurn", "uTouch"],
    "uniform sampler2D uRest, uDetail, uBend, uMush, uTurn, uTouch;\n"
    + "void main() {\n"
    + "  int i = self(); vec3 p = at(uBend, i).xyz; vec4 q = at(uTurn, i);\n"
    + "  float m = at(uRest, i).w;\n"
    + "  result = vec4(p + m * (at(uMush, i).xyz + turned(q, at(uDetail, i).xyz) - p)\n"
    + "    + turned(q, at(uTouch, i).xyz), 1.0);\n"
    + "}\n");
  const tie = pass(["uRest", "uTieRange", "uTies", "uFrom"],
    "uniform sampler2D uRest, uTieRange, uTies, uFrom;\n"
    + "void main() {\n"
    + "  int i = self(); vec4 range = at(uTieRange, i);\n"
    + "  int first = int(range.x), size = int(range.y);\n"
    + "  if (size == 0) { result = at(uFrom, i); return; }\n"
    + "  vec3 moved = vec3(0.0);\n"
    + "  for (int k = 0; k < size; k++) {\n"
    + "    vec4 link = at(uTies, first + k); int j = int(link.x);\n"
    + "    moved += link.y * (at(uFrom, j).xyz - at(uRest, j).xyz);\n"
    + "  }\n"
    + "  result = vec4(at(uRest, i).xyz + moved, 1.0);\n"
    + "}\n");
  const shade = pass(["uRanges", "uFaces", "uFrom"],
    "uniform sampler2D uRanges, uFaces, uFrom;\n"
    + "void main() {\n"
    + "  int i = self(); vec4 range = at(uRanges, i);\n"
    + "  int first = int(range.z), size = int(range.w);\n"
    + "  vec3 a = at(uFrom, i).xyz, sum = vec3(0.0);\n"
    + "  for (int k = 0; k < size; k++) {\n"
    + "    vec4 face = at(uFaces, first + k);\n"
    + "    sum += cross(at(uFrom, int(face.x)).xyz - a, at(uFrom, int(face.y)).xyz - a);\n"
    + "  }\n"
    + "  float length2 = dot(sum, sum);\n"
    + "  result = vec4(length2 > 0.0 ? sum * inversesqrt(length2) : vec3(0.0), 1.0);\n"
    + "}\n");

  const run = (material, output, inputs = {}) => {
    for (const [name, value] of Object.entries(inputs)) material.uniforms[name].value = value;
    quad.material = material;
    renderer.setRenderTarget(output);
    renderer.render(scene, camera);
  };

  const drawn = {
    uPosed: {value: posed.texture},
    uTurn: {value: rotation.texture},
    uNormals: {value: normals.texture},
    uRestNormal: {value: constant.uRestNormal},
    uDetail: {value: constant.uDetail}
  };
  const HEADER = "uniform highp sampler2D uPosed, uTurn, uNormals, uRestNormal, uDetail;\n"
    + "attribute float aWeld;\n"
    + "ivec2 weldCell() { int i = int(aWeld + 0.5); return ivec2(i % " + WIDTH + ", i / " + WIDTH + "); }\n"
    + "vec3 turnedBy(vec4 q, vec3 p) {\n"
    + "  vec3 t = 2.0 * cross(q.xyz, p);\n"
    + "  return p + q.w * t + cross(q.xyz, t);\n"
    + "}\n";
  const NORMAL = "ivec2 here = weldCell();\n"
    + "bool isBent = texelFetch(uDetail, here, 0).w > 0.5;\n"
    + "vec3 authored = vec3(normal) - (isBent ? texelFetch(uRestNormal, here, 0).xyz : vec3(0.0));\n"
    + "vec3 carried = turnedBy(texelFetch(uTurn, here, 0), authored);\n"
    + "if (isBent) carried += texelFetch(uNormals, here, 0).xyz;\n"
    + "vec3 objectNormal = normalize(carried);\n";

  const materials = new Map();
  const materialFor = source => {
    if (!materials.has(source)) {
      const material = source.clone();
      // Preserve the source material's current shader and skin-texture uniforms.
      material.onBeforeCompile = (shader, used) => {
        source.onBeforeCompile?.call(source, shader, used);
        Object.assign(shader.uniforms, drawn);
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\n" + HEADER)
          .replace("#include <beginnormal_vertex>", NORMAL)
          .replace("#include <begin_vertex>",
            "vec3 transformed = texelFetch(uPosed, weldCell(), 0).xyz;");
      };
      material.customProgramCacheKey = () =>
        (source.customProgramCacheKey?.call(source) ?? "") + "|gpu-pose-v3";
      material.needsUpdate = true;
      materials.set(source, {source, material, version: source.version});
    }
    return materials.get(source).material;
  };
  const syncMaterials = () => {
    for (const state of materials.values()) {
      state.material.color.copy(state.source.color);
      state.material.roughness = state.source.roughness;
      if (state.version !== state.source.version) {
        state.version = state.source.version;
        state.material.needsUpdate = true;
      }
    }
  };

  const depth = new THREE.MeshDepthMaterial({depthPacking: THREE.RGBADepthPacking});
  depth.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, drawn);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\n" + HEADER)
      .replace("#include <begin_vertex>", "vec3 transformed = texelFetch(uPosed, weldCell(), 0).xyz;");
  };
  depth.customProgramCacheKey = () => "gpu-pose-depth";

  const items = parts.map(({source, weld}) => {
    const geometry = new THREE.BufferGeometry(), from = source.geometry;
    for (const [name, attribute] of Object.entries(from.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(from.index);
    for (const group of from.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    geometry.setDrawRange(from.drawRange.start, from.drawRange.count);
    geometry.setAttribute("aWeld", new THREE.BufferAttribute(Float32Array.from(weld), 1));
    const material = Array.isArray(source.material)
      ? source.material.map(materialFor) : materialFor(source.material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = source.name + " (gpu posed)";
    mesh.frustumCulled = false;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    // The shadow pass must read the posed points too, or it casts the standing body.
    mesh.customDepthMaterial = depth;
    mesh.visible = false;
    bodyGroup.add(mesh);
    return mesh;
  });

  return {
    meshes: items,
    /** visible(k) says whether part k is drawn; null hides everything. */
    show(visible) {
      syncMaterials();
      items.forEach((mesh, k) => { mesh.visible = Boolean(visible?.(k)); });
    },
    syncMaterials,
    /** bulge and soft are rest-space xyz offsets for every welded vertex. */
    update(bulge, soft) {
      syncMaterials();
      bones.forEach(({q, t}, b) => {
        uniforms.uBoneQ.value[b].set(q.x, q.y, q.z, q.w);
        uniforms.uBoneD.value[b].set(
          0.5 * (t.x * q.w + t.y * q.z - t.z * q.y),
          0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x),
          0.5 * (t.x * q.y - t.y * q.x + t.z * q.w),
          -0.5 * (t.x * q.x + t.y * q.y + t.z * q.z));
      });
      for (const [map, source] of [[offsets, bulge], [touch, soft]]) {
        const out = map.image.data;
        for (let i = 0; i < count; i++) {
          out[i * 4] = source[i * 3];
          out[i * 4 + 1] = source[i * 3 + 1];
          out[i * 4 + 2] = source[i * 3 + 2];
        }
        map.needsUpdate = true;
      }
      const previousTarget = renderer.getRenderTarget();
      try {
        run(rotate, rotation);
        run(bendPass, bend, {uOffsets: offsets});
        let from = bend;
        for (let k = 0; k < iterations; k++) {
          const to = k % 2 ? mushB : mushA;
          run(smooth, to, {uFrom: from.texture});
          from = to;
        }
        run(combine, combined, {
          uBend: bend.texture, uMush: from.texture,
          uTurn: rotation.texture, uTouch: touch
        });
        run(tie, posed, {uFrom: combined.texture});
        run(shade, normals, {uFrom: posed.texture});
      } finally {
        renderer.setRenderTarget(previousTarget);
      }
    },
    /** Read posed xyz values for CPU/GPU validation. */
    read() {
      const pixels = new Float32Array(WIDTH * rows(count) * 4);
      const out = new Float32Array(count * 3);
      renderer.readRenderTargetPixels(posed, 0, 0, WIDTH, rows(count), pixels);
      for (let i = 0; i < count; i++) out.set(pixels.subarray(i * 4, i * 4 + 3), i * 3);
      return out;
    },
    /** Read per-pass numeric ranges for hardware-driver regression diagnosis. */
    inspect() {
      const summarizeArray = (values, stride = 1) => {
        let min = Infinity, max = -Infinity, maxAbs = 0, nonFinite = 0, maxAt = -1;
        for (let i = 0; i < values.length; i++) {
          const value = values[i];
          if (!Number.isFinite(value)) { nonFinite++; continue; }
          min = Math.min(min, value);
          max = Math.max(max, value);
          if (Math.abs(value) > maxAbs) { maxAbs = Math.abs(value); maxAt = i; }
        }
        return {
          length: values.length,
          min: Number.isFinite(min) ? min : null,
          max: Number.isFinite(max) ? max : null,
          maxAbs,
          maxAt,
          nonFinite,
          samples: maxAt >= 0
            ? Array.from(values.slice(Math.max(0, maxAt - stride), Math.min(values.length, maxAt + stride + 1)))
            : []
        };
      };
      const summarize = renderTarget => {
        const pixels = new Float32Array(WIDTH * rows(count) * 4);
        renderer.readRenderTargetPixels(renderTarget, 0, 0, WIDTH, rows(count), pixels);
        const stats = summarizeArray(pixels.subarray(0, count * 4), 4);
        const vertex = stats.maxAt >= 0 ? Math.floor(stats.maxAt / 4) : -1;
        return {
          ...stats,
          maxVertex: vertex,
          maxComponent: stats.maxAt >= 0 ? stats.maxAt % 4 : -1,
          maxVertexValue: vertex >= 0
            ? Array.from(pixels.subarray(vertex * 4, vertex * 4 + 4)) : null,
          nearbyVertices: vertex >= 0
            ? [vertex - 1, vertex, vertex + 1].filter(i => i >= 0 && i < count)
              .map(i => ({index: i, value: Array.from(pixels.subarray(i * 4, i * 4 + 4))}))
            : []
        };
      };
      const ranges = constant.uRanges.image.data;
      const nearData = constant.uNear.image.data;
      const neighborStats = summarizeArray(nearData, 4);
      const rangeStats = summarizeArray(ranges, 4);
      const maxDegreeEntry = Array.from({length: count}, (_, i) => ({
        index: i, offset: near.head[i * 2], degree: near.head[i * 2 + 1]
      })).reduce((best, item) => item.degree > best.degree ? item : best, {index: -1, offset: 0, degree: -1});
      let invalidNeighborIndices = 0, maxNeighborIndex = -1;
      for (let i = 0; i < nearData.length; i += 4) {
        const value = nearData[i];
        if (i / 4 < near.flat.image.width * near.flat.image.height && i < near.flat.image.data.length
            && Number.isFinite(value) && value >= count) invalidNeighborIndices++;
        if (Number.isFinite(value)) maxNeighborIndex = Math.max(maxNeighborIndex, value);
      }
      const firstPass = summarize(mushA);
      const peakVertex = firstPass.maxVertex;
      // Re-run each relaxation iteration into the normal ping-pong targets and
      // capture the full output after every pass. This distinguishes a first-pass
      // raster/lookup failure from corruption that accumulates across iterations.
      const relaxationIterations = [];
      let diagnosticFrom = bend;
      for (let iteration = 0; iteration < iterations; iteration++) {
        const diagnosticTo = iteration % 2 ? mushB : mushA;
        run(smooth, diagnosticTo, {uFrom: diagnosticFrom.texture});
        const pixels = new Float32Array(WIDTH * rows(count) * 4);
        renderer.readRenderTargetPixels(diagnosticTo, 0, 0, WIDTH, rows(count), pixels);
        const stage = summarizeArray(pixels.subarray(0, count * 4), 4);
        const vertex = stage.maxAt >= 0 ? Math.floor(stage.maxAt / 4) : -1;
        relaxationIterations.push({
          iteration: iteration + 1,
          maxAbs: stage.maxAbs,
          min: stage.min,
          max: stage.max,
          nonFinite: stage.nonFinite,
          maxVertex: vertex,
          maxComponent: stage.maxAt >= 0 ? stage.maxAt % 4 : -1,
          maxValue: vertex >= 0
            ? Array.from(pixels.subarray(vertex * 4, vertex * 4 + 4)) : null,
          trackedVertex: peakVertex >= 0
            ? Array.from(pixels.subarray(peakVertex * 4, peakVertex * 4 + 4)) : null
        });
        diagnosticFrom = diagnosticTo;
      }
      const peakOffset = near.head[peakVertex * 2];
      const peakDegree = near.head[peakVertex * 2 + 1];
      const peakNeighbors = [];
      const nearPixels = near.flat.image.data;
      const bendPixels = new Float32Array(WIDTH * rows(count) * 4);
      renderer.readRenderTargetPixels(bend, 0, 0, WIDTH, rows(count), bendPixels);
      const expectedAverage = [0, 0, 0];
      for (let k = 0; k < peakDegree; k++) {
        const neighbor = nearPixels[(peakOffset + k) * 4];
        const j = Math.round(neighbor);
        if (k < 12) peakNeighbors.push({index: j, value: Array.from(bendPixels.subarray(j * 4, j * 4 + 4))});
        for (let c = 0; c < 3; c++) expectedAverage[c] += bendPixels[j * 4 + c] / peakDegree;
      }
      const expectedGpuReadback = Array.from(bendPixels.subarray(peakVertex * 4, peakVertex * 4 + 4));
      const rangeAtPeak = Array.from(ranges.subarray(peakVertex * 4, peakVertex * 4 + 4));
      const previousTarget = renderer.getRenderTarget();
      let sampledByGpu = [];
      try {
        relaxProbe.uniforms.uProbeVertex.value = peakVertex;
        run(relaxProbe, relaxProbeTarget, {uFrom: bend.texture});
        const probePixels = new Float32Array(13 * 4);
        renderer.readRenderTargetPixels(relaxProbeTarget, 0, 0, 13, 1, probePixels);
        sampledByGpu = Array.from({length: 13}, (_, i) => ({
          pixel: i, value: Array.from(probePixels.subarray(i * 4, i * 4 + 4))
        }));
      } finally {
        renderer.setRenderTarget(previousTarget);
      }
      return {
        rotation: summarize(rotation),
        bend: summarize(bend),
        relaxA: firstPass,
        relaxB: summarize(mushB),
        combined: summarize(combined),
        posed: summarize(posed),
        relaxationIterations,
        peakRelaxationVertex: {
          index: peakVertex,
          packedRange: rangeAtPeak,
          cpuRange: [peakOffset, peakDegree],
          expectedAverageFromGpuBend: expectedAverage,
          sourceBendValue: expectedGpuReadback,
          firstTwelveNeighbors: peakNeighbors,
          actualGpuTextureSamples: sampledByGpu
        },
        adjacencyInputs: {
          ranges: rangeStats,
          neighborTexture: neighborStats,
          maxDegreeEntry,
          maxNeighborIndex,
          invalidNeighborIndices,
          nearFlatEntries: near.flat.image.width * near.flat.image.height
        }
      };
    }
  };
}
