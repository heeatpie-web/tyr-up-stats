// A small WebGL2 renderer the 3D replay and the armor models share (no dependencies).
//
// It draws into its own hidden canvas and the caller copies the picture onto a normal 2D canvas, where labels, tracers and
// clicks work as before. The graphics card's depth buffer decides what hides what, so nothing is sorted in JavaScript, a
// tank is one draw call at full detail, and a hill in front of a tank hides exactly the part it should.
//
// Space: x, y and up in one unit (the caller's), a camera given as a 3 x 3 rotation whose rows are screen right, screen up
// and toward the viewer. A renderer is null when WebGL2 isn't available, and callers then use their 2D painter.

const TANK_VS = `#version 300 es
precision highp float;
in vec3 aPos; in vec3 aNrm; in float aPart; in vec4 aCol;
uniform mat3 uCam; uniform vec4 uView;      // screen: scale x, scale y, offset x, offset y (clip space)
uniform float uDepth;                       // clip depth per unit
uniform vec3 uAt; uniform float uSize;      // where the tank stands, units per metre
uniform vec2 uHull, uTurret;                // cos, sin
uniform vec2 uSlope;                        // the ground's slope east and south: the tank leans with it
uniform vec3 uPivot, uLift;                 // turret pivot (metres), extra turret offset (metres)
uniform vec4 uGun;                          // the barrel: length, width, pitch (radians), height; length 0 for the tank itself
out vec3 vN; out vec4 vC; flat out float vPart;
void main() {
  vec3 p = aPos, n = aNrm; vec2 r = uHull;
  if (uGun.x > 0.0) {
    float c = cos(uGun.z), d = sin(uGun.z); p *= vec3(uGun.x, uGun.y, uGun.y);
    p = vec3(p.x * c - p.z * d + uPivot.x, p.y + uPivot.y, p.x * d + p.z * c + uGun.w); n = vec3(n.x * c - n.z * d, n.y, n.x * d + n.z * c);
  }
  if (aPart > 0.5 && aPart < 1.5) {
    p -= uPivot;
    vec2 a = vec2(uTurret.x * uHull.x + uTurret.y * uHull.y, uTurret.y * uHull.x - uTurret.x * uHull.y);   // turret angle relative to the hull
    p.xy = vec2(p.x * a.x - p.y * a.y, p.x * a.y + p.y * a.x); n.xy = vec2(n.x * a.x - n.y * a.y, n.x * a.y + n.y * a.x);
    p += uPivot + uLift;
  }
  p.xy = vec2(p.x * r.x - p.y * r.y, p.x * r.y + p.y * r.x); n.xy = vec2(n.x * r.x - n.y * r.y, n.x * r.y + n.y * r.x);
  p.z += dot(p.xy, uSlope); n = vec3(n.xy - uSlope * n.z, n.z);
  vec3 s = (p * uSize + uAt) * uCam;        // a row vector times the matrix: the rows given are dotted with the point
  gl_Position = vec4(s.x * uView.x + uView.z, s.y * uView.y + uView.w, -s.z * uDepth, 1.0);
  vN = n; vC = aCol; vPart = aPart;
}`;
const TANK_FS = `#version 300 es
precision highp float;
in vec3 vN; in vec4 vC; flat in float vPart;
uniform vec3 uLight, uEye; uniform vec4 uShade;   // shade: base, strength, eye share, brightest
uniform vec4 uTint; uniform vec3 uTracks; uniform float uUseTint;
out vec4 o;
void main() {
  vec3 n = normalize(vN); if (dot(n, uEye) < 0.0) n = -n;
  float l = clamp(uShade.x + uShade.y * (dot(n, uLight) + uShade.z * dot(n, uEye)), 0.3, uShade.w);
  vec3 c = uUseTint > 0.5 ? (vPart > 1.5 ? uTracks : uTint.rgb * (vPart > 0.5 ? 1.1 : 1.0)) : vC.rgb;
  o = vec4(min(c * l, 1.0) * uTint.a, uTint.a);
}`;
const GROUND_VS = `#version 300 es
precision highp float;
in vec3 aPos; in vec2 aUv; in vec4 aCol;
uniform mat3 uCam; uniform vec4 uView; uniform float uDepth, uBias; uniform vec3 uAt, uSize;
out vec2 vUv; out vec4 vC;
void main() {
  vec3 s = ((aPos + uAt) * uSize) * uCam; s.z -= uBias;   // set back a little, so a tank isn't cut by the ground it stands on
  gl_Position = vec4(s.x * uView.x + uView.z, s.y * uView.y + uView.w, -s.z * uDepth, 1.0);
  vUv = aUv; vC = aCol;
}`;
const GROUND_FS = `#version 300 es
precision highp float;
in vec2 vUv; in vec4 vC; uniform sampler2D uTex; out vec4 o;
void main() { o = vC.a > 0.5 ? vec4(vC.rgb, 1.0) : vec4(texture(uTex, vUv).rgb, 1.0); }`;
// A standing sheet of smoke: soft ends and top, slow drifting noise, dense enough to read as something you can't see through.
const SMOKE_VS = `#version 300 es
precision highp float;
in vec2 aUv;
uniform mat3 uCam; uniform vec4 uView; uniform float uDepth; uniform vec3 uAt, uAlong, uUp;
out vec2 vUv;
void main() {
  vec3 s = (uAt + uAlong * (aUv.x - 0.5) + uUp * aUv.y) * uCam;
  gl_Position = vec4(s.x * uView.x + uView.z, s.y * uView.y + uView.w, -s.z * uDepth, 1.0);
  vUv = aUv;
}`;
const SMOKE_FS = `#version 300 es
precision highp float;
in vec2 vUv; uniform float uTime, uAlpha, uSeed, uAspect; out vec4 o;
float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main() {
  vec2 p = vec2(vUv.x * uAspect, vUv.y) * 3.2 + vec2(uTime * 0.12 + uSeed, -uTime * 0.18);
  float n = noise(p) * 0.6 + noise(p * 2.3 + 4.1) * 0.4;
  float ends = smoothstep(0.0, 0.05, vUv.x) * smoothstep(1.0, 0.95, vUv.x), top = 1.0 - smoothstep(0.62 + 0.3 * n, 1.0, vUv.y);
  float a = uAlpha * ends * top * (0.72 + 0.28 * n);
  o = vec4(mix(vec3(0.60, 0.65, 0.71), vec3(0.95, 0.97, 0.99), n * 0.75 + vUv.y * 0.25) * a, a);
}`;

function program(gl, vs, fs, attribs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
  attribs.forEach((name, i) => gl.bindAttribLocation(p, i, name));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader failed');
  const at = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const u = gl.getActiveUniform(p, i); at[u.name] = gl.getUniformLocation(p, u.name); }
  return { p, at };
}

function createRenderer() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
  if (!gl) return null;
  const sharp = gl.getExtension('EXT_texture_filter_anisotropic');   // keeps ground seen at a slant from blurring
  const tank = program(gl, TANK_VS, TANK_FS, ['aPos', 'aNrm', 'aPart', 'aCol']), ground = program(gl, GROUND_VS, GROUND_FS, ['aPos', 'aUv', 'aCol']), smoke = program(gl, SMOKE_VS, SMOKE_FS, ['aUv']);
  const meshes = new WeakMap(), grounds = new WeakMap();
  let lost = false; canvas.addEventListener('webglcontextlost', () => { lost = true; });

  const buffer = data => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
  const attr = (i, n, type, norm, stride, off) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, norm, stride, off); };
  // A mesh in { P: xyz per vertex, N: xyz per triangle, tri, part }. Uploaded once, flat shaded, one draw call.
  const uploadMesh = M => {
    let m = meshes.get(M); if (m) return m;
    const data = new Float32Array(M.T * 21);
    for (let t = 0, o = 0; t < M.T; t++) for (let k = 0; k < 3; k++) {
      const v = M.tri[t * 3 + k] * 3;
      data[o++] = M.P[v + 1]; data[o++] = M.P[v]; data[o++] = M.P[v + 2];   // forward, right, up
      data[o++] = M.N[t * 3 + 1]; data[o++] = M.N[t * 3]; data[o++] = M.N[t * 3 + 2]; data[o++] = M.part[t];
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); buffer(data);
    attr(0, 3, gl.FLOAT, false, 28, 0); attr(1, 3, gl.FLOAT, false, 28, 12); attr(2, 1, gl.FLOAT, false, 28, 24);
    m = { vao, n: M.T * 3, colors: null }; meshes.set(M, m); return m;
  };
  // A six-sided gun barrel one metre long and one wide, along +x: part 1, so it turns with the turret.
  const barrel = (() => {
    const v = []; for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2, b = (k + 1) / 6 * Math.PI * 2, c = (a + b) / 2, q = (x, r) => [x, Math.cos(r) / 2, Math.sin(r) / 2, 0, Math.cos(c), Math.sin(c)]; v.push(...q(0, a), ...q(1, a), ...q(1, b), ...q(0, a), ...q(1, b), ...q(0, b)); }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); buffer(new Float32Array(v)); attr(0, 3, gl.FLOAT, false, 24, 0); attr(1, 3, gl.FLOAT, false, 24, 12); return { vao, n: 36 };
  })();
  const sheet = (() => { const vao = gl.createVertexArray(); gl.bindVertexArray(vao); buffer(new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1])); attr(0, 2, gl.FLOAT, false, 0, 0); return { vao, n: 6 }; })();
  let cam = null;
  const camera = u => { gl.uniformMatrix3fv(u.uCam, false, cam.m); gl.uniform4fv(u.uView, cam.view); gl.uniform1f(u.uDepth, cam.depth); };

  return {
    canvas, gl, get lost() { return lost || gl.isContextLost(); },
    // Start a picture of w x h CSS pixels. rows: camera axes (right, up, toward viewer); scale: pixels per unit; ox, oy: where the origin lands.
    begin({ w, h, ratio, rows, scale, ox, oy, reach }) {
      const W = Math.max(1, Math.round(w * ratio)), H = Math.max(1, Math.round(h * ratio));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      cam = { m: new Float32Array(rows.flat()), view: [2 * scale / w, 2 * scale / h, 2 * ox / w - 1, 1 - 2 * oy / h], depth: 1 / reach, eye: rows[2] };
      gl.viewport(0, 0, W, H); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.colorMask(true, true, true, true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    },
    // Ground geometry: `key` is the object it belongs to, build() returns { pos, uv, col, index }, texture a canvas (redrawn when `version` changes).
    ground({ key, build, texture, version, at, size, depthOnly = false, bias = 0 }) {
      let q = grounds.get(key);
      if (!q) {
        const d = build(), vao = gl.createVertexArray(); gl.bindVertexArray(vao);
        buffer(d.pos); attr(0, 3, gl.FLOAT, false, 0, 0); buffer(d.uv); attr(1, 2, gl.FLOAT, false, 0, 0); buffer(d.col); attr(2, 4, gl.UNSIGNED_BYTE, true, 0, 0);
        const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.index, gl.STATIC_DRAW);
        q = { vao, n: d.index.length, type: d.index.BYTES_PER_ELEMENT === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, tex: gl.createTexture(), version: undefined }; grounds.set(key, q);
      }
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, q.tex);
      if (q.version !== version) {
        if (texture) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texture); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([70, 84, 92, 255]));
        gl.generateMipmap(gl.TEXTURE_2D); if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        q.version = version;
      }
      gl.useProgram(ground.p); camera(ground.at); gl.uniform3fv(ground.at.uAt, at); gl.uniform3fv(ground.at.uSize, size); gl.uniform1f(ground.at.uBias, bias); gl.uniform1i(ground.at.uTex, 0);
      if (depthOnly) gl.colorMask(false, false, false, false);
      gl.bindVertexArray(q.vao); gl.drawElements(gl.TRIANGLES, q.n, q.type, 0); gl.colorMask(true, true, true, true);
    },
    // One tank. colors: a byte RGBA per triangle (armor), or null to use tint/tracks (replay).
    tank({ mesh, at = [0, 0, 0], size = 1, hull = 0, turret = null, lift = [0, 0, 0], pivot = [0, 0, 0], colors = null, tint = [1, 1, 1], tracks = [0.16, 0.18, 0.2], alpha = 1, light, shade, gun = null, slope = [0, 0] }) {
      const m = uploadMesh(mesh), u = tank.at, tur = turret ?? hull; gl.useProgram(tank.p); camera(u); gl.bindVertexArray(m.vao);
      if (colors) {
        const v = new Uint8Array(m.n * 4); for (let t = 0; t < mesh.T; t++) for (let k = 0; k < 3; k++) v.set(colors.subarray(t * 4, t * 4 + 4), (t * 3 + k) * 4);
        m.colors ??= gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.colors); gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW); attr(3, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      } else { gl.disableVertexAttribArray(3); gl.vertexAttrib4f(3, 1, 1, 1, 1); }
      gl.uniform3fv(u.uAt, at); gl.uniform1f(u.uSize, size); gl.uniform2f(u.uHull, Math.cos(hull), Math.sin(hull)); gl.uniform2f(u.uTurret, Math.cos(tur), Math.sin(tur));
      gl.uniform3fv(u.uPivot, pivot); gl.uniform3fv(u.uLift, lift); gl.uniform3fv(u.uLight, light); gl.uniform3fv(u.uEye, cam.eye); gl.uniform4fv(u.uShade, shade);
      gl.uniform4f(u.uTint, ...tint, alpha); gl.uniform3fv(u.uTracks, tracks); gl.uniform1f(u.uUseTint, colors ? 0 : 1); gl.uniform4f(u.uGun, 0, 0, 0, 0); gl.uniform2fv(u.uSlope, slope);
      const paint = () => {
        gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.n);
        if (!gun) return;   // the armor meshes leave the gun out: { length, width, pitch, up, color }
        gl.bindVertexArray(barrel.vao); gl.vertexAttrib1f(2, 1); gl.vertexAttrib4f(3, 1, 1, 1, 1);
        gl.uniform4f(u.uGun, gun.length, gun.width, gun.pitch ?? 0, gun.up); gl.uniform4f(u.uTint, ...gun.color, alpha); gl.uniform1f(u.uUseTint, 1);
        gl.drawArrays(gl.TRIANGLES, 0, barrel.n);
        gl.uniform4f(u.uGun, 0, 0, 0, 0); gl.uniform4f(u.uTint, ...tint, alpha); gl.uniform1f(u.uUseTint, colors ? 0 : 1);
      };
      if (alpha < 1) { gl.colorMask(false, false, false, false); paint(); gl.colorMask(true, true, true, true); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); paint(); gl.disable(gl.BLEND); } else paint();
    },
    // A smoke wall: at its foot, along (the wall's whole length) and up as vectors.
    smoke({ at, along, up, alpha, time, seed }) {
      const u = smoke.at; gl.useProgram(smoke.p); camera(u); gl.uniform3fv(u.uAt, at); gl.uniform3fv(u.uAlong, along); gl.uniform3fv(u.uUp, up);
      gl.uniform1f(u.uAlpha, alpha); gl.uniform1f(u.uTime, time); gl.uniform1f(u.uSeed, seed); gl.uniform1f(u.uAspect, Math.hypot(...along) / Math.max(1e-6, Math.hypot(...up)));
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.bindVertexArray(sheet.vao); gl.drawArrays(gl.TRIANGLES, 0, sheet.n); gl.depthMask(true); gl.disable(gl.BLEND);
    },
  };
}

// One renderer per use: the replay's picture stays one size, the armor models come in many. Made again if the graphics card resets.
const made = new Map();
export function renderer(use) {
  let r = made.get(use);
  if (r === undefined || r?.lost) { try { r = createRenderer(); } catch (err) { console.warn(`3D: using the simple painter (${err.message})`); r = null; } made.set(use, r); }
  return r;
}
