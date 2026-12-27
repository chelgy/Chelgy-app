var VS_QUAD = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

var FS_SCALE_H = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D src; uniform vec2 srcSize;      // texture size (unrotated)
uniform int rot;                                   // 0,1,2,3 = 0/90/180/270 clockwise
uniform float scale;                               // output px per rotated-source px (x)
uniform float offX;                                // crop offset in rotated-source px
uniform float a; uniform float support;            // cubic param, kernel radius in src px
uniform float rotH;
float cubic(float x){ x = abs(x);
  if (x < 1.0) return ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0;
  if (x < 2.0) return ((a * x - 5.0 * a) * x + 8.0 * a) * x - 4.0 * a;
  return 0.0; }
vec4 fetchRot(float rx, float ry){             // rotated-space pixel centre -> source texel
  vec2 r;
  if (rot == 0) r = vec2(rx, ry);
  else if (rot == 1) r = vec2(ry, srcSize.y - 1.0 - rx);        // 90 cw
  else if (rot == 2) r = vec2(srcSize.x - 1.0 - rx, srcSize.y - 1.0 - ry);
  else r = vec2(srcSize.x - 1.0 - ry, rx);                      // 270 cw
  // The outermost source column/row is read from its neighbour: browser decoders can
  // bleed chroma from the coded padding into that single edge pixel (seen as a green
  // strip); ffmpeg's edge pixel is effectively its neighbour, so this matches the pod.
  ivec2 t = clamp(ivec2(r), ivec2(1), max(ivec2(srcSize) - 2, ivec2(1)));
  return texelFetch(src, t, 0);
}
void main(){
  float ox = floor(gl_FragCoord.x);
  float ry = floor(gl_FragCoord.y);
  // ffmpeg/swscale centre alignment: src = (dst + 0.5) / scale - 0.5
  float cx = (ox + 0.5) / scale - 0.5 + offX;
  float k = max(1.0, 1.0 / scale);                 // widen kernel when shrinking
  float r = support * k;
  vec4 acc = vec4(0.0); float wsum = 0.0;
  int lo = int(floor(cx - r)), hi = int(ceil(cx + r));
  for (int ii = lo; ii <= hi; ii++) {
    float sx = float(ii);
    if (abs(sx - cx) > r) continue;
    float w = cubic((sx - cx) / k);
    acc += w * fetchRot(sx, ry);
    wsum += w;
  }
  o = acc / wsum;
}`;

var FS_SCALE_V = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D src; uniform vec2 srcSize;
uniform float scale; uniform float offY; uniform float a; uniform float support;
float cubic(float x){ x = abs(x);
  if (x < 1.0) return ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0;
  if (x < 2.0) return ((a * x - 5.0 * a) * x + 8.0 * a) * x - 4.0 * a;
  return 0.0; }
void main(){
  float ox = floor(gl_FragCoord.x);
  float oy = floor(gl_FragCoord.y);
  float cy = (oy + 0.5) / scale - 0.5 + offY;
  float k = max(1.0, 1.0 / scale);
  float r = support * k;
  vec4 acc = vec4(0.0); float wsum = 0.0;
  int lo = int(floor(cy - r)), hi = int(ceil(cy + r));
  for (int ii = lo; ii <= hi; ii++) {
    float sy = float(ii);
    if (abs(sy - cy) > r) continue;
    float w = cubic((sy - cy) / k);
    ivec2 t = clamp(ivec2(int(ox), int(sy)), ivec2(0), ivec2(srcSize) - 1);
    acc += w * texelFetch(src, t, 0);
    wsum += w;
  }
  o = clamp(acc / wsum, 0.0, 1.0);
}`;

var FS_FINAL = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv; out vec4 o;
uniform sampler2D img; uniform vec2 imgSize;
uniform sampler3D lut; uniform float lutN; uniform int useLut;
uniform sampler2D broll; uniform int useBroll; uniform float brollAlpha;
uniform sampler2D caps; uniform int useCaps;
// A still on the pods is turned into YUV with BT.601 (the default for an image with no
// colour tags) and read back as BT.709 with the footage, which tints it slightly. Same
// shift here, so b-roll comes out the colour the pods made it. Measured: device b-roll
// mean (202,125,87) vs pods (200,120,83) before this.
const mat3 BROLL_709_FROM_601 = mat3(1.086400, 0.096546, -0.014106, -0.072349, 0.845052, -0.027694, -0.014051, 0.058402, 1.041800);
vec3 L(ivec3 i){ return texelFetch(lut, i, 0).rgb; }
vec3 tetra(vec3 c){
  vec3 s = clamp(c, 0.0, 1.0) * (lutN - 1.0);
  ivec3 p = ivec3(floor(s)); ivec3 n = min(p + 1, ivec3(int(lutN) - 1));
  vec3 d = s - vec3(p);
  vec3 c000 = L(p), c111 = L(n);
  // Same six-tetrahedron split as ffmpeg's interp_tetrahedral.
  if (d.r > d.g) {
    if (d.g > d.b) { vec3 c100=L(ivec3(n.x,p.y,p.z)), c110=L(ivec3(n.x,n.y,p.z));
      return (1.0-d.r)*c000 + (d.r-d.g)*c100 + (d.g-d.b)*c110 + d.b*c111; }
    else if (d.r > d.b) { vec3 c100=L(ivec3(n.x,p.y,p.z)), c101=L(ivec3(n.x,p.y,n.z));
      return (1.0-d.r)*c000 + (d.r-d.b)*c100 + (d.b-d.g)*c101 + d.g*c111; }
    else { vec3 c001=L(ivec3(p.x,p.y,n.z)), c101=L(ivec3(n.x,p.y,n.z));
      return (1.0-d.b)*c000 + (d.b-d.r)*c001 + (d.r-d.g)*c101 + d.g*c111; }
  } else {
    if (d.b > d.g) { vec3 c001=L(ivec3(p.x,p.y,n.z)), c011=L(ivec3(p.x,n.y,n.z));
      return (1.0-d.b)*c000 + (d.b-d.g)*c001 + (d.g-d.r)*c011 + d.r*c111; }
    else if (d.b > d.r) { vec3 c010=L(ivec3(p.x,n.y,p.z)), c011=L(ivec3(p.x,n.y,n.z));
      return (1.0-d.g)*c000 + (d.g-d.b)*c010 + (d.b-d.r)*c011 + d.r*c111; }
    else { vec3 c010=L(ivec3(p.x,n.y,p.z)), c110=L(ivec3(n.x,n.y,p.z));
      return (1.0-d.g)*c000 + (d.g-d.r)*c010 + (d.r-d.b)*c110 + d.b*c111; }
  }
}
void main(){
  ivec2 px = ivec2(gl_FragCoord.xy);
  // img rows are stored top-first (image order); the canvas is bottom-first (GL order).
  vec3 c = texelFetch(img, ivec2(px.x, int(imgSize.y) - 1 - px.y), 0).rgb;
  // b-roll BEFORE the grade, same as the pods: the stills are generated neutral on
  // purpose so the film look lands on them too and they match the footage.
  ivec2 ip = ivec2(px.x, int(imgSize.y) - 1 - px.y);        // image-order row for overlays
  if (useBroll == 1) { vec4 b = texelFetch(broll, ip, 0); c = mix(c, clamp(BROLL_709_FROM_601 * b.rgb, 0.0, 1.0), b.a * brollAlpha); }
  if (useLut == 1) c = tetra(c);
  if (useCaps == 1) { vec4 s = texelFetch(caps, ip, 0); c = mix(c, s.rgb, s.a); }
  o = vec4(c, 1.0);
}`;

var FS_NV12 = `#version 300 es
precision highp float;
uniform sampler2D img; uniform ivec2 size;     // img is the final frame, canvas (bottom-first) order
uniform int full;                              // 1 = full range (0-255), 0 = limited (16-235)
out vec4 o;
const vec3 K = vec3(0.2126, 0.7152, 0.0722);
vec3 px(int x, int r) { return texelFetch(img, ivec2(x, size.y - 1 - r), 0).rgb; }   // r: image row, top first
float Y(vec3 c) { return full == 1 ? dot(c, K) : (16.0 + 219.0 * dot(c, K)) / 255.0; }
vec2 UV(int b, int j) {
  vec3 c = (px(2*b, 2*j) + px(2*b+1, 2*j) + px(2*b, 2*j+1) + px(2*b+1, 2*j+1)) * 0.25;
  float y = dot(c, K);
  float s = full == 1 ? 255.0 : 224.0;
  return vec2((128.0 + s * (c.b - y) / 1.8556) / 255.0, (128.0 + s * (c.r - y) / 1.5748) / 255.0);
}
void main() {
  int gx = int(gl_FragCoord.x), gy = int(gl_FragCoord.y);
  if (gy < size.y) { int x = gx * 4; o = vec4(Y(px(x, gy)), Y(px(x+1, gy)), Y(px(x+2, gy)), Y(px(x+3, gy))); }
  else { int j = gy - size.y; vec2 a = UV(gx * 2, j), b = UV(gx * 2 + 1, j); o = vec4(a.x, a.y, b.x, b.y); }
}`;

export function compileShader(r, e, t) {
  let i = r.createShader(e);
  r.shaderSource(i, t);
  r.compileShader(i);
  if (!r.getShaderParameter(i, r.COMPILE_STATUS)) {
    throw new Error("shader: " + r.getShaderInfoLog(i));
  }
  return i;
}

export function linkProgram(r, e) {
  let t = r.createProgram();
  r.attachShader(t, compileShader(r, r.VERTEX_SHADER, VS_QUAD));
  r.attachShader(t, compileShader(r, r.FRAGMENT_SHADER, e));
  r.bindAttribLocation(t, 0, "p");
  r.linkProgram(t);
  if (!r.getProgramParameter(t, r.LINK_STATUS)) {
    throw new Error("link: " + r.getProgramInfoLog(t));
  }
  let i = {};
  let n = r.getProgramParameter(t, r.ACTIVE_UNIFORMS);
  for (let s = 0; s < n; s++) {
    let a = r.getActiveUniform(t, s).name;
    i[a] = r.getUniformLocation(t, a);
  }
  return {
    p: t,
    u: i,
  };
}

export var FramePipeline = class {
  constructor(e, { cubicA: t = -0.6 } = {}) {
    this.canvas = e;
    this.W = e.width;
    this.H = e.height;
    this.cubicA = t;
    let i = e.getContext("webgl2", {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      colorSpace: "srgb",
    });
    if (!i) {
      throw new Error("WebGL2 isn't available on this device.");
    }
    this.gl = i;
    this.float = !!i.getExtension("EXT_color_buffer_float");
    this.pH = linkProgram(i, FS_SCALE_H);
    this.pV = linkProgram(i, FS_SCALE_V);
    this.pF = linkProgram(i, FS_FINAL);
    let n = i.createBuffer();
    i.bindBuffer(i.ARRAY_BUFFER, n);
    i.bufferData(i.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), i.STATIC_DRAW);
    i.enableVertexAttribArray(0);
    i.vertexAttribPointer(0, 2, i.FLOAT, false, 0, 0);
    i.pixelStorei(i.UNPACK_COLORSPACE_CONVERSION_WEBGL, i.NONE);
    i.pixelStorei(i.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.srcTex = this.tex();
    this.capTex = this.tex();
    this.brollTex = this.tex();
    this.lutTex = i.createTexture();
    this.lutN = 0;
    this.fbA = null;
    this.fbB = null;
  }
  tex() {
    let e = this.gl;
    let t = e.createTexture();
    e.bindTexture(e.TEXTURE_2D, t);
    for (let [i, n] of [
      [e.TEXTURE_MIN_FILTER, e.NEAREST],
      [e.TEXTURE_MAG_FILTER, e.NEAREST],
      [e.TEXTURE_WRAP_S, e.CLAMP_TO_EDGE],
      [e.TEXTURE_WRAP_T, e.CLAMP_TO_EDGE],
    ]) {
      e.texParameteri(e.TEXTURE_2D, i, n);
    }
    return t;
  }
  target(e, t, i) {
    let n = this.gl;
    if (i && i.w === e && i.h === t) {
      return i;
    }
    // Clips of different heights need a different buffer. Let go of the old one: it used to
    // be left behind on the GPU at every such cut (16 MB each for 1080p, 66 MB for 4K).
    if (i) {
      n.deleteFramebuffer(i.fb);
      n.deleteTexture(i.t);
    }
    let s = this.tex();
    if (this.float) {
      n.texImage2D(n.TEXTURE_2D, 0, n.RGBA16F, e, t, 0, n.RGBA, n.HALF_FLOAT, null);
    } else {
      n.texImage2D(n.TEXTURE_2D, 0, n.RGBA8, e, t, 0, n.RGBA, n.UNSIGNED_BYTE, null);
    }
    let a = n.createFramebuffer();
    n.bindFramebuffer(n.FRAMEBUFFER, a);
    n.framebufferTexture2D(n.FRAMEBUFFER, n.COLOR_ATTACHMENT0, n.TEXTURE_2D, s, 0);
    return {
      t: s,
      fb: a,
      w: e,
      h: t,
    };
  }
  setLut(e) {
    let t = this.gl;
    if (!e) {
      this.lutN = 0;
      return;
    }
    let i = e.size;
    let n = new Float32Array(i * i * i * 4);
    for (let s = 0, a = 0; s < i * i * i; s++) {
      n[a++] = e.data[s * 3];
      n[a++] = e.data[s * 3 + 1];
      n[a++] = e.data[s * 3 + 2];
      n[a++] = 1;
    }
    t.bindTexture(t.TEXTURE_3D, this.lutTex);
    t.texParameteri(t.TEXTURE_3D, t.TEXTURE_MIN_FILTER, t.NEAREST);
    t.texParameteri(t.TEXTURE_3D, t.TEXTURE_MAG_FILTER, t.NEAREST);
    t.texImage3D(t.TEXTURE_3D, 0, t.RGBA32F, i, i, i, 0, t.RGBA, t.FLOAT, n);
    this.lutN = i;
  }
  setCaptions(e) {
    let t = this.gl;
    this.hasCaps = !!e;
    if (e) {
      t.bindTexture(t.TEXTURE_2D, this.capTex);
      t.texImage2D(t.TEXTURE_2D, 0, t.RGBA8, this.W, this.H, 0, t.RGBA, t.UNSIGNED_BYTE, e);
    }
  }
  setBroll(e, t = 1) {
    this.hasBroll = !!e;
    this.brollAlpha = t;
    if (e) {
      this.brollTex = this.scale(e, 0, "Broll").t;
    }
  }
  scale(e, t = 0, i = "") {
    let n = this.gl;
    let s = this.W;
    let a = this.H;
    let o = e.displayWidth || e.width;
    let c = e.displayHeight || e.height;
    let u = i ? (this["srcTex" + i] ||= this.tex()) : this.srcTex;
    n.activeTexture(n.TEXTURE0);
    n.bindTexture(n.TEXTURE_2D, u);
    n.pixelStorei(n.UNPACK_FLIP_Y_WEBGL, false);
    n.texImage2D(n.TEXTURE_2D, 0, n.RGBA8, n.RGBA, n.UNSIGNED_BYTE, e);
    let l = ((Math.round(t / 90) % 4) + 4) % 4;
    let d = l % 2 ? c : o;
    let f = l % 2 ? o : c;
    let h = Math.max(s / d, a / f);
    let m = Math.round(d * h);
    let p = Math.round(f * h);
    let b = m / d;
    let y = p / f;
    let S = (m - s) / 2 / b;
    let _ = (p - a) / 2 / y;
    let T = (this["fbA" + i] = this.target(s, f, this["fbA" + i]));
    n.bindFramebuffer(n.FRAMEBUFFER, T.fb);
    n.viewport(0, 0, s, f);
    n.useProgram(this.pH.p);
    n.bindTexture(n.TEXTURE_2D, u);
    let x = this.pH.u;
    n.uniform1i(x.src, 0);
    n.uniform2f(x.srcSize, o, c);
    n.uniform1i(x.rot, l);
    n.uniform1f(x.scale, b);
    n.uniform1f(x.offX, S);
    n.uniform1f(x.a, this.cubicA);
    n.uniform1f(x.support, 2);
    n.uniform1f(x.rotH, f);
    n.drawArrays(n.TRIANGLE_STRIP, 0, 4);
    let E = (this["fbB" + i] = this.target(s, a, this["fbB" + i]));
    n.bindFramebuffer(n.FRAMEBUFFER, E.fb);
    n.viewport(0, 0, s, a);
    n.useProgram(this.pV.p);
    n.bindTexture(n.TEXTURE_2D, T.t);
    let C = this.pV.u;
    n.uniform1i(C.src, 0);
    n.uniform2f(C.srcSize, s, f);
    n.uniform1f(C.scale, y);
    n.uniform1f(C.offY, _);
    n.uniform1f(C.a, this.cubicA);
    n.uniform1f(C.support, 2);
    n.drawArrays(n.TRIANGLE_STRIP, 0, 4);
    return E;
  }
  bindOutput() {
    let e = this.gl;
    let t = this.W;
    let i = this.H;
    if (this.nv12) {
      if (!this.fbC) {
        let n = this.tex();
        e.texImage2D(e.TEXTURE_2D, 0, e.RGBA8, t, i, 0, e.RGBA, e.UNSIGNED_BYTE, null);
        let s = e.createFramebuffer();
        e.bindFramebuffer(e.FRAMEBUFFER, s);
        e.framebufferTexture2D(e.FRAMEBUFFER, e.COLOR_ATTACHMENT0, e.TEXTURE_2D, n, 0);
        this.fbC = {
          t: n,
          fb: s,
          w: t,
          h: i,
        };
      }
      e.bindFramebuffer(e.FRAMEBUFFER, this.fbC.fb);
    } else {
      e.bindFramebuffer(e.FRAMEBUFFER, null);
    }
    e.viewport(0, 0, t, i);
  }
  draw(e, t = 0) {
    let i = this.gl;
    let n = this.W;
    let s = this.H;
    this.scale(e, t);
    this.bindOutput();
    i.useProgram(this.pF.p);
    let a = this.pF.u;
    i.activeTexture(i.TEXTURE0);
    i.bindTexture(i.TEXTURE_2D, this.fbB.t);
    i.uniform1i(a.img, 0);
    i.uniform2f(a.imgSize, n, s);
    i.activeTexture(i.TEXTURE1);
    i.bindTexture(i.TEXTURE_3D, this.lutTex);
    i.uniform1i(a.lut, 1);
    i.uniform1f(a.lutN, this.lutN);
    i.uniform1i(a.useLut, this.lutN ? 1 : 0);
    i.activeTexture(i.TEXTURE2);
    i.bindTexture(i.TEXTURE_2D, this.brollTex);
    i.uniform1i(a.broll, 2);
    i.uniform1i(a.useBroll, this.hasBroll ? 1 : 0);
    i.uniform1f(a.brollAlpha, this.brollAlpha || 1);
    i.activeTexture(i.TEXTURE3);
    i.bindTexture(i.TEXTURE_2D, this.capTex);
    i.uniform1i(a.caps, 3);
    i.uniform1i(a.useCaps, this.hasCaps ? 1 : 0);
    i.drawArrays(i.TRIANGLE_STRIP, 0, 4);
    i.activeTexture(i.TEXTURE0);
  }
  setNV12(e) {
    if (e && !this.pN) {
      this.enableNV12();
    }
    this.nv12 = !!e;
  }
  enableNV12() {
    let e = this.gl;
    if (this.W % 4 || this.H % 2) {
      throw new Error("nv12 needs width % 4 == 0");
    }
    this.nv12 = true;
    this.pN = linkProgram(e, FS_NV12);
    let t = this.tex();
    e.texImage2D(e.TEXTURE_2D, 0, e.RGBA8, this.W / 4, (this.H * 3) / 2, 0, e.RGBA, e.UNSIGNED_BYTE, null);
    let i = e.createFramebuffer();
    e.bindFramebuffer(e.FRAMEBUFFER, i);
    e.framebufferTexture2D(e.FRAMEBUFFER, e.COLOR_ATTACHMENT0, e.TEXTURE_2D, t, 0);
    this.fbN = {
      t,
      fb: i,
    };
    this.bytes = (this.W * this.H * 3) / 2;
    this.pbos = [0, 1, 2, 3].map(() => {
      let n = e.createBuffer();
      e.bindBuffer(e.PIXEL_PACK_BUFFER, n);
      e.bufferData(e.PIXEL_PACK_BUFFER, this.bytes, e.STREAM_READ);
      return n;
    });
    e.bindBuffer(e.PIXEL_PACK_BUFFER, null);
    this.nSubmit = 0;
  }
  submitNV12() {
    let e = this.gl;
    let t = this.W;
    let i = this.H;
    e.bindFramebuffer(e.FRAMEBUFFER, this.fbN.fb);
    e.viewport(0, 0, t / 4, (i * 3) / 2);
    e.useProgram(this.pN.p);
    e.activeTexture(e.TEXTURE0);
    e.bindTexture(e.TEXTURE_2D, this.fbC.t);
    e.uniform1i(this.pN.u.img, 0);
    e.uniform2i(this.pN.u.size, t, i);
    e.uniform1i(this.pN.u.full, this.nv12Full ? 1 : 0);
    e.drawArrays(e.TRIANGLE_STRIP, 0, 4);
    let n = this.nSubmit++ % this.pbos.length;
    e.bindBuffer(e.PIXEL_PACK_BUFFER, this.pbos[n]);
    e.readPixels(0, 0, t / 4, (i * 3) / 2, e.RGBA, e.UNSIGNED_BYTE, 0);
    e.bindBuffer(e.PIXEL_PACK_BUFFER, null);
    let s = e.fenceSync(e.SYNC_GPU_COMMANDS_COMPLETE, 0);
    e.flush();
    return {
      k: n,
      sync: s,
    };
  }
  async collectNV12(e) {
    let t = this.gl;
    for (let n = 0; ; n++) {
      let s = t.clientWaitSync(e.sync, 0, 0);
      if (s === t.ALREADY_SIGNALED || s === t.CONDITION_SATISFIED) {
        break;
      }
      // The browser took the graphics context away. This used to be read as "ready", and the
      // render carried on with blank frames.
      if (s === t.WAIT_FAILED) throw new Error("graphics context lost");
      await new Promise((a) => setTimeout(a, n < 50 ? 0 : 2));
    }
    t.deleteSync(e.sync);
    let i = new Uint8Array(this.bytes);
    t.bindBuffer(t.PIXEL_PACK_BUFFER, this.pbos[e.k]);
    t.getBufferSubData(t.PIXEL_PACK_BUFFER, 0, i);
    t.bindBuffer(t.PIXEL_PACK_BUFFER, null);
    return i;
  }
  read() {
    let e = this.gl;
    let t = this.W;
    let i = this.H;
    let n = new Uint8Array(t * i * 4);
    e.bindFramebuffer(e.FRAMEBUFFER, this.nv12 && this.fbC ? this.fbC.fb : null);
    e.readPixels(0, 0, t, i, e.RGBA, e.UNSIGNED_BYTE, n);
    let s = new Uint8Array(t * i * 4);
    let a = t * 4;
    for (let o = 0; o < i; o++) {
      s.set(n.subarray((i - 1 - o) * a, (i - o) * a), o * a);
    }
    return s;
  }
};
