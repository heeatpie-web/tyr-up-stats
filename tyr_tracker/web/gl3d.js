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
uniform vec3 uTilt;                         // in the air: nose up and right side down (radians), and the height it turns about (metres)
uniform vec3 uPivot, uLift;                 // turret pivot (metres), extra turret offset (metres)
uniform vec2 uGun;                          // the barrel: how much thicker than life, pitch (radians); 0 for the tank itself
uniform vec3 uGunAt;                        // the joint it tips about (metres)
uniform vec4 uCast;                         // its shadow: how far east and south per unit of height, the ground under it, and 1; else 0
out vec3 vN; out vec4 vC; flat out float vPart;
void main() {
  vec3 p = aPos, n = aNrm; vec2 r = uHull;
  if (uGun.x > 0.0) {
    float c = cos(uGun.y), d = sin(uGun.y); p.yz *= uGun.x;
    p = vec3(p.x * c - p.z * d, p.y, p.x * d + p.z * c) + uGunAt; n = vec3(n.x * c - n.z * d, n.y, n.x * d + n.z * c);
  }
  if (aPart > 0.5 && aPart < 1.5) {
    p -= uPivot;
    vec2 a = vec2(uTurret.x * uHull.x + uTurret.y * uHull.y, uTurret.y * uHull.x - uTurret.x * uHull.y);   // turret angle relative to the hull
    p.xy = vec2(p.x * a.x - p.y * a.y, p.x * a.y + p.y * a.x); n.xy = vec2(n.x * a.x - n.y * a.y, n.x * a.y + n.y * a.x);
    p += uPivot + uLift;
  }
  if (uTilt.x != 0.0 || uTilt.y != 0.0) {
    vec2 a = vec2(cos(uTilt.y), sin(uTilt.y)), b = vec2(cos(uTilt.x), sin(uTilt.x)); p.z -= uTilt.z;
    p.yz = vec2(p.y * a.x + p.z * a.y, p.z * a.x - p.y * a.y); n.yz = vec2(n.y * a.x + n.z * a.y, n.z * a.x - n.y * a.y);
    p.xz = vec2(p.x * b.x - p.z * b.y, p.x * b.y + p.z * b.x); n.xz = vec2(n.x * b.x - n.z * b.y, n.x * b.y + n.z * b.x); p.z += uTilt.z;
  }
  p.xy = vec2(p.x * r.x - p.y * r.y, p.x * r.y + p.y * r.x); n.xy = vec2(n.x * r.x - n.y * r.y, n.x * r.y + n.y * r.x);
  p.z += dot(p.xy, uSlope); n = vec3(n.xy - uSlope * n.z, n.z);
  vec3 q = p * uSize + uAt;
  if (uCast.w > 0.5) { float up = max(0.0, q.z - uCast.z - dot(p.xy, uSlope) * uSize); q = vec3(q.xy + uCast.xy * up, q.z - up); }
  vec3 s = q * uCam;        // a row vector times the matrix: the rows given are dotted with the point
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
in vec2 vUv; in vec4 vC; uniform sampler2D uTex, uGrain; out vec4 o;
float grit(vec2 q) { return texture(uGrain, q).r - 0.5; }
float line(float x, float w) { float d = abs(fract(x - 0.5) - 0.5), f = fwidth(x); return (1.0 - smoothstep(w, w + f * 1.5, d)) * clamp(0.35 / max(f, 1e-4), 0.0, 1.0); }   // fades out where it would only flicker
vec3 enlarged(vec2 at) {   // Catmull-Rom in five reads
  vec2 n = vec2(textureSize(uTex, 0)), p = at * n, m = floor(p - 0.5) + 0.5, f = p - m;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w = w1 + w2;
  vec2 a = (m - 1.0) / n, b = (m + w2 / w) / n, d = (m + 2.0) / n;
  vec4 s = vec4(textureLod(uTex, vec2(b.x, a.y), 0.0).rgb, 1.0) * w.x * w0.y + vec4(textureLod(uTex, vec2(a.x, b.y), 0.0).rgb, 1.0) * w0.x * w.y + vec4(textureLod(uTex, b, 0.0).rgb, 1.0) * w.x * w.y
    + vec4(textureLod(uTex, vec2(d.x, b.y), 0.0).rgb, 1.0) * w3.x * w.y + vec4(textureLod(uTex, vec2(b.x, d.y), 0.0).rgb, 1.0) * w.x * w3.y;
  vec3 c = s.rgb / s.a; return c + 0.14 * (c - textureLod(uTex, at, 1.6).rgb);
}
void main() {
  if (vC.a > 0.95) { o = vec4(vC.rgb, 1.0); return; }
  if (vC.a > 0.78) {   // an old stone wall or a bridge's metal side: uv is metres along it and metres below its top
    vec3 c = vC.rgb; float big = grit(vUv * vec2(0.012, 0.009)), streak = grit(vec2(vUv.x * 0.05, vUv.y * 0.004 + 0.3)), down = vUv.y;
    if (vC.a > 0.85) {
      c *= 1.0 + 0.55 * big + 0.6 * streak - 0.2 * line(down / 6.0 + big * 0.25, 0.018);
      float patch_ = smoothstep(0.02, 0.16, grit(vec2(vUv.x * 0.006, 0.37))), leaf = grit(vUv * vec2(0.07, 0.06)), hang = patch_ * (5.0 + 22.0 * grit(vec2(vUv.x * 0.022, 0.71)));   // creeper over the edge, in some places only
      c = mix(c, vec3(0.33, 0.15, 0.15) * (1.0 + 1.6 * leaf), 0.8 * patch_ * smoothstep(-1.0, 3.0, hang - down + leaf * 9.0));
    } else {
      c *= 1.0 + 0.3 * big + 0.25 * streak - 0.24 * line(vUv.x / 9.0, 0.012) - 0.16 * line(down / 2.2 + 0.5, 0.02);
      c = mix(c, vec3(0.50, 0.27, 0.15), 0.75 * smoothstep(0.03, 0.14, big * 0.7 + streak * 0.5));
    }
    c *= 1.0 + 0.16 * (1.0 - smoothstep(0.0, 0.5, down)); o = vec4(clamp(c, 0.0, 1.0), 1.0); return;
  }
  if (vC.a > 0.7) {   // a wall: panels, a lighter edge along the top, dark toward the ground
    vec3 c = vC.rgb; float up = vUv.y;
    c *= 1.0 - 0.22 * line(vUv.x / 4.0, 0.03) - 0.16 * line(up / 2.4, 0.04); c *= 0.94 + 0.12 * texture(uGrain, vUv * 0.035).r + 0.06 * step(0.5, fract(floor(vUv.x / 4.0) * 0.37 + floor(up / 2.4) * 0.61));
    c *= mix(0.55, 1.0, smoothstep(-0.5, 3.2, up)); o = vec4(c, 1.0); return;
  }
  vec2 across = fwidth(vUv); float texels = max(across.x, across.y) * float(textureSize(uTex, 0).x), near = smoothstep(1.1, 0.25, texels);
  if (vC.a > 0.1 && vC.a < 0.4) { o = vec4(clamp(vC.rgb * (1.0 + 1.1 * grit(vUv * 0.21) + 0.8 * grit(vUv * 0.55 + 0.3)), 0.0, 1.0), 1.0); return; }   // a bush: leaves that stay where they are
  // The map picture has about a pixel a metre. Close up it is enlarged along smooth curves and its own edges are sharpened; nothing is laid over it.
  vec3 c = texture(uTex, vUv).rgb;
  if (near > 0.0) c = mix(c, enlarged(vUv), near);
  if (vC.a > 0.4) c *= vC.r * 2.0;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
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

// Compiling is only started here; asking how it went (finished) is what waits for the graphics driver, so everything is started first.
function program(gl, vs, fs, attribs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
  attribs.forEach((name, i) => gl.bindAttribLocation(p, i, name));
  gl.linkProgram(p); return p;
}
function finished(gl, p) {
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader failed');
  const at = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const u = gl.getActiveUniform(p, i); at[u.name] = gl.getUniformLocation(p, u.name); }
  return { p, at };
}

// A square of soft grey noise that repeats without a seam. Mean 0.5.
function grainTile(n = 128) {
  const v = new Float32Array(n * n), out = new Uint8Array(n * n);
  for (const [cells, amount] of [[8, 0.2], [24, 0.25], [64, 0.4]]) {
    const at = Float32Array.from({ length: cells * cells }, (_, i) => { const x = Math.sin(i * 127.1 + cells * 311.7) * 43758.5453; return x - Math.floor(x) - 0.5; }), s = f => f * f * (3 - 2 * f);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = i / n * cells, y = j / n * cells, a = Math.floor(x), b = Math.floor(y), fx = s(x - a), fy = s(y - b), q = (p, r) => at[(r % cells) * cells + p % cells];
      v[j * n + i] += amount * ((q(a, b) * (1 - fx) + q(a + 1, b) * fx) * (1 - fy) + (q(a, b + 1) * (1 - fx) + q(a + 1, b + 1) * fx) * fy);
    }
  }
  for (let i = 0; i < n * n; i++) out[i] = Math.round(Math.max(0, Math.min(1, 0.5 + v[i])) * 255);
  return { n, out };
}

function startRenderer() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
  if (!gl) return null;
  const sharp = gl.getExtension('EXT_texture_filter_anisotropic');   // keeps ground seen at a slant from blurring
  return { canvas, gl, sharp, programs: [program(gl, TANK_VS, TANK_FS, ['aPos', 'aNrm', 'aPart', 'aCol']), program(gl, GROUND_VS, GROUND_FS, ['aPos', 'aUv', 'aCol']), program(gl, SMOKE_VS, SMOKE_FS, ['aUv'])] };
}
function createRenderer(started = startRenderer()) {
  if (!started) return null;
  const { canvas, gl, sharp, programs } = started, [tank, ground, smoke] = programs.map(p => finished(gl, p));
  const meshes = new WeakMap(), grounds = new Map(), GROUNDS = 2;   // the flat and the raised ground of one match
  let lost = false; canvas.addEventListener('webglcontextlost', () => { lost = true; });

  // A ground's pictures take over 100 MB on the card, and the browser doesn't hurry to free them: only the last ones used are kept. An older one is made again if asked for.
  const dropGrounds = () => { for (const [key, q] of grounds) { if (grounds.size <= GROUNDS) return; grounds.delete(key); gl.deleteTexture(q.tex); gl.deleteVertexArray(q.vao); q.buffers.forEach(b => gl.deleteBuffer(b)); } };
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
  // A gun barrel turned on a lathe: shape is [[metres forward of its joint, radius], ...] from back to front. Part 1, so it turns with the turret.
  const barrels = new WeakMap(), SIDES = 10;
  const barrelOf = shape => {
    let b = barrels.get(shape); if (b) return b;
    const v = [], at = (x, r, a, n) => [x, Math.cos(a) * r, Math.sin(a) * r, n[0], Math.cos(a) * n[1], Math.sin(a) * n[1]];
    for (let q = 0; q + 1 < shape.length; q++) {
      const [x0, r0] = shape[q], [x1, r1] = shape[q + 1], l = Math.hypot(x1 - x0, r1 - r0) || 1, n = [(r0 - r1) / l, (x1 - x0) / l];
      for (let k = 0; k < SIDES; k++) { const a = k / SIDES * Math.PI * 2, c = (k + 1) / SIDES * Math.PI * 2; v.push(...at(x0, r0, a, n), ...at(x1, r1, a, n), ...at(x1, r1, c, n), ...at(x0, r0, a, n), ...at(x1, r1, c, n), ...at(x0, r0, c, n)); }
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao); buffer(new Float32Array(v)); attr(0, 3, gl.FLOAT, false, 24, 0); attr(1, 3, gl.FLOAT, false, 24, 12);
    b = { vao, n: v.length / 6 }; barrels.set(shape, b); return b;
  };
  const sheet = (() => { const vao = gl.createVertexArray(); gl.bindVertexArray(vao); buffer(new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1])); attr(0, 2, gl.FLOAT, false, 0, 0); return { vao, n: 6 }; })();
  let cam = null, grain = null;
  const grainTexture = () => {
    if (grain) return grain;
    const { n, out } = grainTile(); grain = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, grain);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, n, n, 0, gl.RED, gl.UNSIGNED_BYTE, out); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); return grain;
  };
  const camera = u => { gl.uniformMatrix3fv(u.uCam, false, cam.m); gl.uniform4fv(u.uView, cam.view); gl.uniform1f(u.uDepth, cam.depth); };

  return {
    canvas, gl, get lost() { return lost || gl.isContextLost(); },
    // Start a picture of w x h CSS pixels. rows: camera axes (right, up, toward viewer); scale: pixels per unit; ox, oy: where the origin lands.
    begin({ w, h, ratio, rows, scale, ox, oy, reach }) {
      const W = Math.max(1, Math.round(w * ratio)), H = Math.max(1, Math.round(h * ratio));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      cam = { px: [2 / w, 2 / h], m: new Float32Array(rows.flat()), view: [2 * scale / w, 2 * scale / h, 2 * ox / w - 1, 1 - 2 * oy / h], depth: 1 / reach, eye: rows[2] };
      gl.viewport(0, 0, W, H); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.colorMask(true, true, true, true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    },
    // Ground geometry: `key` is the object it belongs to, build() returns { pos, uv, col, index }, texture a canvas (redrawn when `version` changes).
    ground({ key, build, texture, version, at, size, depthOnly = false, bias = 0, part = null }) {
      let q = grounds.get(key);
      if (!q) {
        const d = build(), vao = gl.createVertexArray(); gl.bindVertexArray(vao);
        const buffers = [buffer(d.pos)]; attr(0, 3, gl.FLOAT, false, 0, 0); buffers.push(buffer(d.uv)); attr(1, 2, gl.FLOAT, false, 0, 0); buffers.push(buffer(d.col)); attr(2, 4, gl.UNSIGNED_BYTE, true, 0, 0);
        const ib = gl.createBuffer(); buffers.push(ib); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.index, gl.STATIC_DRAW);
        q = { vao, buffers, n: d.index.length, split: d.split ?? d.index.length, type: d.index.BYTES_PER_ELEMENT === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, tex: gl.createTexture(), version: undefined };
      }
      grounds.delete(key); grounds.set(key, q); dropGrounds();   // the last used stays at the end
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, q.tex);
      if (q.version !== version) {
        if (texture) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texture); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([70, 84, 92, 255]));
        gl.generateMipmap(gl.TEXTURE_2D); if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        q.version = version;
      }
      gl.useProgram(ground.p); camera(ground.at); gl.uniform3fv(ground.at.uAt, at); gl.uniform3fv(ground.at.uSize, size); gl.uniform1f(ground.at.uBias, bias); gl.uniform1i(ground.at.uTex, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, grainTexture()); gl.uniform1i(ground.at.uGrain, 1); gl.activeTexture(gl.TEXTURE0);
      if (depthOnly) gl.colorMask(false, false, false, false);
      gl.bindVertexArray(q.vao); { const from = part === 'blocks' ? q.split : 0, to = part === 'land' ? q.split : q.n; gl.drawElements(gl.TRIANGLES, to - from, q.type, from * (q.type === gl.UNSIGNED_INT ? 4 : 2)); } gl.colorMask(true, true, true, true);
    },
    // One tank. colors: a byte RGBA per triangle (armor), or null to use tint/tracks (replay).
    tank({ mesh, at = [0, 0, 0], size = 1, hull = 0, turret = null, lift = [0, 0, 0], pivot = [0, 0, 0], colors = null, tint = [1, 1, 1], tracks = [0.16, 0.18, 0.2], alpha = 1, light, shade, gun = null, slope = [0, 0], tilt = [0, 0, 0], cast = null, ghost = false, edge = 0 }) {
      const m = uploadMesh(mesh), u = tank.at, tur = turret ?? hull; gl.useProgram(tank.p); camera(u); gl.bindVertexArray(m.vao);
      if (colors) {
        const v = new Uint8Array(m.n * 4); for (let t = 0; t < mesh.T; t++) for (let k = 0; k < 3; k++) v.set(colors.subarray(t * 4, t * 4 + 4), (t * 3 + k) * 4);
        m.colors ??= gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.colors); gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW); attr(3, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      } else { gl.disableVertexAttribArray(3); gl.vertexAttrib4f(3, 1, 1, 1, 1); }
      gl.uniform3fv(u.uAt, at); gl.uniform1f(u.uSize, size); gl.uniform2f(u.uHull, Math.cos(hull), Math.sin(hull)); gl.uniform2f(u.uTurret, Math.cos(tur), Math.sin(tur));
      gl.uniform3fv(u.uPivot, pivot); gl.uniform3fv(u.uLift, lift); gl.uniform3fv(u.uLight, light); gl.uniform3fv(u.uEye, cam.eye); gl.uniform4fv(u.uShade, shade);
      gl.uniform4f(u.uTint, ...tint, alpha); gl.uniform3fv(u.uTracks, tracks); gl.uniform1f(u.uUseTint, colors ? 0 : 1); gl.uniform2f(u.uGun, 0, 0); gl.uniform2fv(u.uSlope, slope); gl.uniform3fv(u.uTilt, tilt); gl.uniform4f(u.uCast, ...(cast ?? [0, 0, 0]), cast ? 1 : 0);
      const paint = () => {
        gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.n);
        if (!gun) return;   // the armor meshes leave the gun out: { shape, at, pitch, fat, color }
        const barrel = barrelOf(gun.shape); gl.bindVertexArray(barrel.vao); gl.vertexAttrib1f(2, 1); gl.vertexAttrib4f(3, 1, 1, 1, 1);
        gl.uniform2f(u.uGun, gun.fat ?? 1, gun.pitch ?? 0); gl.uniform3fv(u.uGunAt, gun.at); gl.uniform4f(u.uTint, ...gun.color, alpha); gl.uniform1f(u.uUseTint, 1);
        gl.drawArrays(gl.TRIANGLES, 0, barrel.n);
        gl.uniform2f(u.uGun, 0, 0); gl.uniform4f(u.uTint, ...tint, alpha); gl.uniform1f(u.uUseTint, colors ? 0 : 1);
      };
      if (edge) {   // a line this many pixels wide round it: the shape in one colour, nudged each way. Drawn before the tanks, which cover its middle
        const [ex, ey] = cam.px, v = cam.view; gl.depthMask(false);
        for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; gl.uniform4f(u.uView, v[0], v[1], v[2] + Math.cos(a) * edge * ex, v[3] + Math.sin(a) * edge * ey); paint(); }
        gl.depthMask(true); return;
      }
      if (cast) {   // drawn before the tanks: where its flattened parts overlap, the shadow gets no darker
        gl.enable(gl.BLEND); gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false); paint(); gl.depthMask(true); gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); return;
      }
      if (ghost) {   // only where something stands in front of it
        gl.enable(gl.BLEND); gl.depthMask(false); gl.depthFunc(gl.GREATER); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE); paint(); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); return;
      }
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
const made = new Map(), starting = new Map();
// Lets the graphics driver compile in the background, so the first 3D picture doesn't wait for it.
export function warmRenderer(use) {
  if (made.has(use) || starting.has(use)) return;
  try { const s = startRenderer(); if (s) starting.set(use, s); } catch { /* renderer() tries again and says so */ }
}
export function renderer(use) {
  let r = made.get(use);
  if (r === undefined || r?.lost) { const s = starting.get(use); starting.delete(use); try { r = createRenderer(s?.gl.isContextLost() ? undefined : s); } catch (err) { console.warn(`3D: using the simple painter (${err.message})`); r = null; } made.set(use, r); }
  return r;
}
