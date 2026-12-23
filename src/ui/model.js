import { tr } from './words.js';
// A small viewer of 3D models: GLB, STL and OBJ, on WebGL 2 and with no library. It shows the shape, its colours and its
// base texture under a fixed studio light. Animations, morphs and the compressed forms of GLB are left out, and said.
const MAX_TRIANGLES = 6_000_000;

// ---- 4×4 matrices, by columns ----

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a, b) {
  const out = new Array(16);
  for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}
function fromParts([x, y, z] = [0, 0, 0], [qx, qy, qz, qw] = [0, 0, 0, 1], [sx, sy, sz] = [1, 1, 1]) {
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx, 2 * (qx * qy + qz * qw) * sx, 2 * (qx * qz - qy * qw) * sx, 0,
    2 * (qx * qy - qz * qw) * sy, (1 - 2 * (qx * qx + qz * qz)) * sy, 2 * (qy * qz + qx * qw) * sy, 0,
    2 * (qx * qz + qy * qw) * sz, 2 * (qy * qz - qx * qw) * sz, (1 - 2 * (qx * qx + qy * qy)) * sz, 0,
    x, y, z, 1,
  ];
}
function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => {
  const n = Math.hypot(...v) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};
function lookAt(eye, target) {
  const z = unit(sub(eye, target));
  const x = unit(cross([0, 1, 0], z));
  const y = cross(z, x);
  return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
}

// ---- files, each into parts of { position, normal, uv, color, index, matrix, base, texture, metal, blend } ----

function flatNormals(position) {
  const out = new Float32Array(position.length);
  for (let i = 0; i + 8 < position.length; i += 9) {
    const a = position.subarray(i, i + 3);
    const n = unit(cross(sub(position.subarray(i + 3, i + 6), a), sub(position.subarray(i + 6, i + 9), a)));
    out.set(n, i);
    out.set(n, i + 3);
    out.set(n, i + 6);
  }
  return out;
}
function smoothNormals(position, index) {
  if (!index) return flatNormals(position);
  const out = new Float32Array(position.length);
  for (let i = 0; i + 2 < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const at = position.subarray(a, a + 3);
    const n = cross(sub(position.subarray(b, b + 3), at), sub(position.subarray(c, c + 3), at));
    for (const v of [a, b, c]) for (let k = 0; k < 3; k += 1) out[v + k] += n[k];
  }
  for (let i = 0; i < out.length; i += 3) out.set(unit(out.subarray(i, i + 3)), i);
  return out;
}

const COMPONENTS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const KNOWN = new Set(['KHR_materials_unlit', 'KHR_texture_transform', 'KHR_mesh_quantization', 'KHR_materials_specular', 'KHR_materials_ior', 'KHR_materials_clearcoat', 'KHR_materials_transmission', 'KHR_materials_emissive_strength', 'KHR_materials_sheen', 'KHR_materials_volume', 'KHR_lights_punctual', 'KHR_materials_variants']);

async function readGlb(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error(tr('No es un archivo GLB.'));
  if (view.getUint32(4, true) !== 2) throw new Error(tr('Es un GLB de una versión vieja: exportalo como glTF 2.0.'));
  let json = null;
  let bin = null;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, at + 8, length)));
    else if (type === 0x004e4942) bin = { offset: at + 8, length };
    at += 8 + length;
  }
  if (!json) throw new Error(tr('El GLB no trae ninguna escena.'));
  const missing = (json.extensionsRequired ?? []).filter((name) => !KNOWN.has(name));
  if (missing.length) throw new Error(tr`Usa una compresión que este visor no lee (${missing.join(', ')}). Exportalo sin comprimir.`);
  const bytesOf = (index) => {
    const each = json.bufferViews[index];
    if (json.buffers[each.buffer]?.uri || !bin) throw new Error(tr('El modelo guarda sus datos en otro archivo: exportalo como un solo GLB.'));
    return { offset: bin.offset + (each.byteOffset ?? 0), length: each.byteLength, stride: each.byteStride };
  };
  // Every accessor as tight numbers; normalized integers become 0…1.
  const read = (index, asFloat) => {
    const each = json.accessors[index];
    const Kind = COMPONENTS[each.componentType];
    const width = WIDTH[each.type];
    if (!Kind || !width) throw new Error(tr('El modelo tiene datos en una forma que este visor no lee.'));
    const out = asFloat ? new Float32Array(each.count * width) : new Uint32Array(each.count * width);
    if (each.bufferView === undefined) return out;
    const { offset, stride } = bytesOf(each.bufferView);
    const size = Kind.BYTES_PER_ELEMENT;
    const step = stride || size * width;
    const start = offset + (each.byteOffset ?? 0);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[each.componentType];
    const scale = asFloat && each.normalized ? 1 / { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[each.componentType] : 1;
    for (let i = 0; i < each.count; i += 1) for (let k = 0; k < width; k += 1) out[i * width + k] = view[get](start + i * step + k * size, true) * scale;
    return Object.assign(out, { width });
  };
  const images = new Map();
  const textureOf = (info) => {
    const image = json.images?.[json.textures?.[info?.index]?.source];
    if (image?.bufferView === undefined) return null;
    const key = json.textures[info.index].source;
    if (!images.has(key)) {
      const { offset, length } = bytesOf(image.bufferView);
      images.set(key, createImageBitmap(new Blob([new Uint8Array(buffer, offset, length)], { type: image.mimeType })).catch(() => null));
    }
    return images.get(key);
  };
  const parts = [];
  let triangles = 0;
  const walk = async (index, above, depth) => {
    const node = json.nodes?.[index];
    if (!node || depth > 200) return;
    const matrix = multiply(above, node.matrix ?? fromParts(node.translation, node.rotation, node.scale));
    for (const each of json.meshes?.[node.mesh]?.primitives ?? []) {
      if ((each.mode ?? 4) !== 4 || each.attributes?.POSITION === undefined) continue;
      const position = read(each.attributes.POSITION, true);
      const indices = each.indices === undefined ? null : read(each.indices, false);
      triangles += (indices?.length ?? position.length / 3) / 3;
      if (triangles > MAX_TRIANGLES) throw new Error(tr('El modelo es demasiado grande para verlo acá.'));
      const material = json.materials?.[each.material] ?? {};
      const pbr = material.pbrMetallicRoughness ?? {};
      const color = each.attributes.COLOR_0 === undefined ? null : read(each.attributes.COLOR_0, true);
      parts.push({
        position, index: indices, matrix, color, colorWidth: color?.width ?? 3,
        normal: each.attributes.NORMAL === undefined ? smoothNormals(position, indices) : read(each.attributes.NORMAL, true),
        uv: each.attributes.TEXCOORD_0 === undefined ? null : read(each.attributes.TEXCOORD_0, true),
        base: pbr.baseColorFactor ?? [1, 1, 1, 1], texture: await textureOf(pbr.baseColorTexture), linear: true,
        metal: pbr.metallicFactor ?? 1, rough: pbr.roughnessFactor ?? 1, glow: material.emissiveFactor ?? [0, 0, 0], blend: material.alphaMode === 'BLEND', mask: material.alphaMode === 'MASK' ? material.alphaCutoff ?? 0.5 : 0,
      });
    }
    for (const child of node.children ?? []) await walk(child, matrix, depth + 1);
  };
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes?.map((_, i) => i) ?? []) await walk(root, identity(), 0);
  return parts;
}

const plain = (position, normal, more = {}) => [{ position, normal, index: null, matrix: identity(), color: null, uv: null, base: [0.72, 0.74, 0.78, 1], texture: null, metal: 0, rough: 0.6, glow: [0, 0, 0], blend: false, mask: 0, ...more }];
// Printers and CAD count up along Z.
const zUp = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

function readStl(buffer) {
  const view = new DataView(buffer);
  const count = buffer.byteLength >= 84 ? view.getUint32(80, true) : 0;
  if (count && 84 + count * 50 === buffer.byteLength) {
    if (count > MAX_TRIANGLES) throw new Error(tr('El modelo es demasiado grande para verlo acá.'));
    const position = new Float32Array(count * 9);
    for (let i = 0; i < count; i += 1) for (let k = 0; k < 9; k += 1) position[i * 9 + k] = view.getFloat32(84 + i * 50 + 12 + k * 4, true);
    return plain(position, flatNormals(position), { matrix: zUp });
  }
  const values = [];
  for (const [, x, y, z] of new TextDecoder().decode(buffer).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) values.push(Number(x), Number(y), Number(z));
  const position = new Float32Array(values.slice(0, values.length - (values.length % 9)));
  return plain(position, flatNormals(position), { matrix: zUp });
}

function readObj(buffer) {
  const points = [];
  const normals = [];
  const outP = [];
  const outN = [];
  for (const line of new TextDecoder().decode(buffer).split('\n')) {
    const [word, ...rest] = line.trim().split(/\s+/);
    if (word === 'v') points.push(rest.slice(0, 3).map(Number));
    else if (word === 'vn') normals.push(rest.slice(0, 3).map(Number));
    else if (word === 'f') {
      const corners = rest.map((each) => {
        const [v, , n] = each.split('/').map(Number);
        return [points[v < 0 ? points.length + v : v - 1], n ? normals[n < 0 ? normals.length + n : n - 1] : null];
      });
      for (let i = 1; i + 1 < corners.length; i += 1) {
        const face = [corners[0], corners[i], corners[i + 1]];
        if (face.some(([p]) => !p)) continue;
        const flat = unit(cross(sub(face[1][0], face[0][0]), sub(face[2][0], face[0][0])));
        for (const [p, n] of face) {
          outP.push(...p);
          outN.push(...(n ?? flat));
        }
        if (outP.length / 9 > MAX_TRIANGLES) throw new Error(tr('El modelo es demasiado grande para verlo acá.'));
      }
    }
  }
  return plain(new Float32Array(outP), new Float32Array(outN));
}

export async function readModel(buffer, ext) {
  const parts = await ({ glb: readGlb, stl: readStl, obj: readObj }[ext])(buffer);
  if (!parts.some((part) => part.position.length)) throw new Error(tr('El modelo no tiene ninguna superficie para mostrar.'));
  return parts;
}

// ---- drawing ----

const VERTEX = `#version 300 es
in vec3 aPosition; in vec3 aNormal; in vec2 aUv; in vec4 aColor;
uniform mat4 uView, uProjection, uModel;
out vec3 vNormal, vEye; out vec2 vUv; out vec4 vColor;
void main() {
  vec4 world = uModel * vec4(aPosition, 1.0);
  vec4 eye = uView * world;
  vEye = eye.xyz; vUv = aUv; vColor = aColor;
  vNormal = mat3(uView) * (transpose(inverse(mat3(uModel))) * aNormal);
  gl_Position = uProjection * eye;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal, vEye; in vec2 vUv; in vec4 vColor;
uniform vec4 uBase; uniform sampler2D uTexture; uniform bool uHasTexture, uLinear; uniform float uMetal, uRough, uMask; uniform vec3 uGlow;
out vec4 outColor;
vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
void main() {
  vec4 base = uBase;
  if (!uLinear) base.rgb = toLinear(base.rgb);
  base *= vColor;
  if (uHasTexture) { vec4 t = texture(uTexture, vUv); base *= vec4(toLinear(t.rgb), t.a); }
  if (base.a < uMask) discard;
  vec3 n = normalize(vNormal); vec3 v = normalize(-vEye);
  if (dot(n, v) < 0.0) n = -n;
  float rough = clamp(uRough, 0.08, 1.0);
  float power = mix(180.0, 6.0, sqrt(rough));
  vec3 spec = mix(vec3(0.04), base.rgb, uMetal);
  vec3 color = base.rgb * mix(1.0, 0.45, uMetal) * mix(vec3(0.20, 0.21, 0.24), vec3(0.62, 0.64, 0.68), n.y * 0.5 + 0.5);
  vec3 lights[3] = vec3[3](normalize(vec3(-0.5, 0.8, 0.9)), normalize(vec3(0.9, 0.2, 0.5)), normalize(vec3(0.1, 0.5, -0.9)));
  float force[3] = float[3](1.15, 0.38, 0.35);
  for (int i = 0; i < 3; i++) {
    float d = max(dot(n, lights[i]), 0.0);
    float s = pow(max(dot(n, normalize(lights[i] + v)), 0.0), power) * (power + 8.0) / 40.0;
    color += force[i] * d * (base.rgb * (1.0 - uMetal * 0.8) + spec * s);
  }
  color += spec * pow(1.0 - max(dot(n, v), 0.0), 4.0) * (1.0 - rough) * 0.6 + uGlow;
  color = color / (color + 0.85) * 1.85;
  outColor = vec4(pow(clamp(color, 0.0, 1.0), vec3(1.0 / 2.2)) * base.a, base.a);
}`;

// A scene on a canvas: { draw(camera), size, triangles, release }. Null when this browser has no WebGL 2.
function createScene(canvas, parts) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const shader = (type, source) => {
    const made = gl.createShader(type);
    gl.shaderSource(made, source);
    gl.compileShader(made);
    return made;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const place = (name) => gl.getUniformLocation(program, name);
  const at = Object.fromEntries(['uView', 'uProjection', 'uModel', 'uBase', 'uTexture', 'uHasTexture', 'uLinear', 'uMetal', 'uRough', 'uMask', 'uGlow'].map((name) => [name, place(name)]));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  const textures = new Map();
  const drawn = parts.map((part) => {
    const { position, matrix: m } = part;
    for (let i = 0; i < position.length; i += 3) {
      for (let k = 0; k < 3; k += 1) {
        const value = m[k] * position[i] + m[4 + k] * position[i + 1] + m[8 + k] * position[i + 2] + m[12 + k];
        if (value < min[k]) min[k] = value;
        if (value > max[k]) max[k] = value;
      }
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const attribute = (name, data, width, fallback) => {
      const slot = gl.getAttribLocation(program, name);
      if (slot < 0) return;
      if (!data) return gl.vertexAttrib4f(slot, ...fallback);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, width, gl.FLOAT, false, 0, 0);
    };
    attribute('aPosition', position, 3);
    attribute('aNormal', part.normal, 3);
    attribute('aUv', part.uv, 2, [0, 0, 0, 0]);
    attribute('aColor', part.color, part.colorWidth, [1, 1, 1, 1]);
    if (part.index) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.index, gl.STATIC_DRAW);
    }
    if (part.texture && !textures.has(part.texture)) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, part.texture);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      textures.set(part.texture, texture);
    }
    const count = part.index?.length ?? position.length / 3;
    triangles += count / 3;
    return { ...part, vao, count, texture: textures.get(part.texture) ?? null, position: null, normal: null, uv: null, color: null, index: Boolean(part.index) };
  }).sort((a, b) => a.blend - b.blend);
  gl.enable(gl.DEPTH_TEST);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const center = min.map((value, k) => (value + max[k]) / 2);
  const radius = Math.hypot(...sub(max, min)) / 2 || 1;
  return {
    triangles: Math.round(triangles),
    size: sub(max, min),
    draw({ yaw, pitch, zoom, pan }) {
      const { width, height } = canvas;
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const aspect = width / height;
      const fov = 0.6;
      const distance = (radius / Math.sin(fov / 2) / Math.min(1, aspect)) * 1.06 * zoom;
      const back = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
      const right = unit(cross([0, 1, 0], back));
      const up = cross(back, right);
      const target = center.map((value, k) => value + (right[k] * pan[0] + up[k] * pan[1]) * radius);
      gl.uniformMatrix4fv(at.uView, false, lookAt(target.map((value, k) => value + back[k] * distance), target));
      gl.uniformMatrix4fv(at.uProjection, false, perspective(fov, aspect, Math.max(distance - radius * 3, distance / 200), distance + radius * 3));
      for (const part of drawn) {
        gl.bindVertexArray(part.vao);
        gl.uniformMatrix4fv(at.uModel, false, part.matrix);
        gl.uniform4fv(at.uBase, part.base);
        gl.uniform3fv(at.uGlow, part.glow);
        gl.uniform1f(at.uMetal, part.metal);
        gl.uniform1f(at.uRough, part.rough);
        gl.uniform1f(at.uMask, part.mask);
        gl.uniform1i(at.uLinear, part.linear ? 1 : 0);
        gl.uniform1i(at.uHasTexture, part.texture ? 1 : 0);
        if (part.texture) gl.bindTexture(gl.TEXTURE_2D, part.texture);
        if (part.blend) gl.enable(gl.BLEND);
        else gl.disable(gl.BLEND);
        if (part.index) gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
        else gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }
    },
    // A page may hold only a few of these at a time.
    release: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}

const START = () => ({ yaw: 0.62, pitch: 0.38, zoom: 1, pan: [0, 0] });

async function load(src, ext) {
  const answer = await fetch(src);
  if (!answer.ok) throw new Error(tr('No se pudo leer el archivo.'));
  return readModel(await answer.arrayBuffer(), ext);
}

// The model on a canvas of its own: drag turns it, the wheel or a pinch comes closer, Shift and drag moves it, and so do
// the arrows, + and −. Returns { ready, reset, stop }; `ready` gives { triangles, size } or throws words for the user.
export function showModel(canvas, src, ext) {
  let camera = START();
  let scene = null;
  let frame = 0;
  let stopped = false;
  // It turns by itself until it is touched, to say it is a thing with a back.
  let turning = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let last = 0;
  const paint = (now) => {
    frame = 0;
    if (stopped || !scene) return;
    if (turning) camera.yaw += Math.min(now - (last || now), 60) * 0.0003;
    last = now;
    const scale = Math.min(devicePixelRatio, 2);
    const [width, height] = [Math.max(1, Math.round(canvas.clientWidth * scale)), Math.max(1, Math.round(canvas.clientHeight * scale))];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    scene.draw(camera);
    if (turning) ask();
  };
  const ask = () => (frame ||= requestAnimationFrame(paint));
  const touch = () => {
    turning = false;
    ask();
  };
  const turn = (dx, dy) => {
    camera.yaw -= dx;
    camera.pitch = Math.max(-1.5, Math.min(1.5, camera.pitch + dy));
    touch();
  };
  const near = (by) => {
    camera.zoom = Math.max(0.05, Math.min(6, camera.zoom * by));
    touch();
  };
  const pointers = new Map();
  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    touch();
  });
  canvas.addEventListener('pointermove', (event) => {
    const from = pointers.get(event.pointerId);
    if (!from) return;
    const [dx, dy] = [event.clientX - from[0], event.clientY - from[1]];
    if (pointers.size === 2) {
      const [other] = [...pointers].filter(([id]) => id !== event.pointerId).map(([, at]) => at);
      const gap = (x, y) => Math.hypot(x - other[0], y - other[1]) || 1;
      near(gap(...from) / gap(event.clientX, event.clientY));
    } else if (event.shiftKey || event.buttons === 2 || event.buttons === 4) {
      const by = (2.2 * camera.zoom) / canvas.clientHeight;
      camera.pan = [camera.pan[0] - dx * by, camera.pan[1] + dy * by];
      touch();
    } else turn(dx * 0.008, dy * 0.008);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
  });
  for (const name of ['pointerup', 'pointercancel']) canvas.addEventListener(name, (event) => pointers.delete(event.pointerId));
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    near(Math.exp(event.deltaY * 0.0012));
  }, { passive: false });
  canvas.addEventListener('keydown', (event) => {
    const by = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, 0.12], ArrowDown: [0, -0.12] }[event.key];
    if (by) turn(...by);
    else if (event.key === '+' || event.key === '=') near(0.88);
    else if (event.key === '-') near(1.14);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  const resized = new ResizeObserver(() => ask());
  resized.observe(canvas);
  return {
    ready: load(src, ext).then((parts) => {
      if (stopped) return null;
      scene = createScene(canvas, parts);
      if (!scene) throw new Error(tr('Este navegador no puede mostrar modelos 3D. Podés descargarlo.'));
      ask();
      return { triangles: scene.triangles, size: scene.size };
    }),
    reset() {
      camera = START();
      ask();
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      resized.disconnect();
      scene?.release();
    },
  };
}

// ---- small pictures of models, for the cards: drawn once each on one hidden canvas, and kept ----

const THUMB = 320;
const THUMB_BYTES = 60 * 1024 * 1024;
const pictures = new Map();
let queue = Promise.resolve();

// Draws the model on `canvas`. Resolves to false when it cannot: the caller keeps its icon.
export function drawThumb(canvas, { id, src, ext, bytes }) {
  if (bytes > THUMB_BYTES) return Promise.resolve(false);
  if (!pictures.has(id)) {
    pictures.set(id, (queue = queue.then(async () => {
      const room = Object.assign(document.createElement('canvas'), { width: THUMB, height: THUMB });
      try {
        const scene = createScene(room, await load(src, ext));
        if (!scene) return null;
        scene.draw(START());
        const picture = await createImageBitmap(room);
        scene.release();
        return picture;
      } catch {
        return null;
      }
    })));
  }
  return pictures.get(id).then((picture) => {
    if (!picture) return false;
    Object.assign(canvas, { width: THUMB, height: THUMB });
    canvas.getContext('2d').drawImage(picture, 0, 0);
    return true;
  });
}
