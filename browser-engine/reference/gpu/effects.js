var VS_FX = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

var FX_COMMON = `#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 o;
uniform vec2 size;
ivec2 P(){ return ivec2(gl_FragCoord.xy); }
vec3 at(sampler2D t, ivec2 p){ return texelFetch(t, clamp(p, ivec2(0), ivec2(size) - 1), 0).rgb; }
float cubicW(float x, float a){ x = abs(x);
  if (x < 1.0) return ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0;
  if (x < 2.0) return ((a * x - 5.0 * a) * x + 8.0 * a) * x - 4.0 * a;
  return 0.0; }
// Bicubic sample at a continuous source position (pixel centres at .5), clamped at edges.
vec3 bicubic(sampler2D t, vec2 q){
  vec2 c = q - 0.5; vec2 f = floor(c); vec2 d = c - f;
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {
    float w = cubicW(float(i) - d.x, -0.6) * cubicW(float(j) - d.y, -0.6);
    acc += w * at(t, ivec2(f) + ivec2(i, j)); ws += w; }
  return acc / ws; }
`;

var FS_GRADE =
  FX_COMMON +
  `
uniform sampler2D img; uniform sampler2D broll; uniform int useBroll; uniform float brollAlpha;
uniform sampler2D dub; uniform int useDub; uniform float dubOp;
uniform sampler3D lut; uniform float lutN; uniform int useLut;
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
  ivec2 p = P();
  vec3 c = at(img, p);
  if (useBroll == 1) { vec4 b = texelFetch(broll, p, 0); c = mix(c, clamp(BROLL_709_FROM_601 * b.rgb, 0.0, 1.0), b.a * brollAlpha); }
  // blend=all_mode=screen:all_opacity=op  ->  A + (screen(A,B) - A) * op
  if (useDub == 1) { vec3 d = at(dub, p); vec3 sc = 1.0 - (1.0 - c) * (1.0 - d); c = c + (sc - c) * dubOp; }
  if (useLut == 1) c = tetra(c);
  o = vec4(c, 1.0);
}`;

var FS_TMIX =
  FX_COMMON +
  `
uniform sampler2D h0, h1, h2, h3, h4, h5; uniform int n;
void main(){ ivec2 p = P();
  vec3 s = at(h0, p);
  if (n > 1) s += at(h1, p); if (n > 2) s += at(h2, p); if (n > 3) s += at(h3, p);
  if (n > 4) s += at(h4, p); if (n > 5) s += at(h5, p);
  o = vec4(s / float(n), 1.0); }`;

var FS_SHIFT =
  FX_COMMON +
  `
uniform sampler2D img; uniform int s;
void main(){ ivec2 p = P();
  o = vec4(at(img, p + ivec2(s, 0)).r, at(img, p).g, at(img, p - ivec2(s, 0)).b, 1.0); }`;

var FS_GEOM =
  FX_COMMON +
  `
uniform sampler2D img; uniform vec2 sc; uniform vec2 scaled; uniform vec2 crop; uniform float ang;
void main(){ ivec2 p = P();
  vec2 q = vec2(p) + 0.5 + crop;                     // position in the scaled frame
  if (ang != 0.0) {
    vec2 c = scaled * 0.5, d = q - c;
    float cs = cos(ang), sn = sin(ang);
    q = c + vec2(cs * d.x + sn * d.y, -sn * d.x + cs * d.y);
    if (q.x < 0.0 || q.y < 0.0 || q.x >= scaled.x || q.y >= scaled.y) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  }
  o = vec4(clamp(bicubic(img, q / sc), 0.0, 1.0), 1.0); }`;

var FS_BOX =
  FX_COMMON +
  `
uniform sampler2D img; uniform int r; uniform ivec2 dir;
void main(){ ivec2 p = P(); vec3 s = vec3(0.0);
  for (int i = -r; i <= r; i++) s += at(img, p + dir * i);
  o = vec4(s / float(2 * r + 1), 1.0); }`;

var FS_EQ =
  FX_COMMON +
  `
uniform sampler2D img; uniform float bright; uniform float sat;
void main(){ vec3 c = at(img, P());
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float Y = 16.0 + 219.0 * y, U = 128.0 + 224.0 * (c.b - y) / 1.8556, V = 128.0 + 224.0 * (c.r - y) / 1.5748;
  Y = clamp(Y + 255.0 * bright, 0.0, 255.0);
  U = clamp(128.0 + (U - 128.0) * sat, 0.0, 255.0); V = clamp(128.0 + (V - 128.0) * sat, 0.0, 255.0);
  float yy = (Y - 16.0) / 219.0, pb = (U - 128.0) / 224.0, pr = (V - 128.0) / 224.0;
  vec3 r = vec3(yy + 1.5748 * pr, yy - 0.1873 * pb - 0.4681 * pr, yy + 1.8556 * pb);
  o = vec4(clamp(r, 0.0, 1.0), 1.0); }`;

var FS_GHOST =
  FX_COMMON +
  `
uniform sampler2D img; uniform ivec2 off; uniform float op;
void main(){ ivec2 p = P(); vec3 c = at(img, p); ivec2 q = p - off;
  if (q.x >= 0 && q.y >= 0 && q.x < int(size.x) && q.y < int(size.y)) c = c * (1.0 - op) + at(img, q) * op;
  o = vec4(c, 1.0); }`;

var FS_BANDS =
  FX_COMMON +
  `
uniform sampler2D img; uniform ivec3 b0, b1, b2; uniform int nb;   // (y, h, dx)
void main(){ ivec2 p = P(); vec3 c = at(img, p);
  for (int i = 0; i < 3; i++) {
    if (i >= nb) break;
    ivec3 b = i == 0 ? b0 : i == 1 ? b1 : b2;
    if (p.y >= b.x && p.y < b.x + b.y) { int sx = p.x - b.z; if (sx >= 0 && sx < int(size.x)) c = at(img, ivec2(sx, p.y)); }
  }
  o = vec4(c, 1.0); }`;

var FS_FIN =
  FX_COMMON +
  `
uniform sampler2D img; uniform sampler2D caps; uniform int useCaps;
uniform sampler2D burn; uniform int useBurn; uniform float burnOp;
void main(){ ivec2 g = P(); ivec2 p = ivec2(g.x, int(size.y) - 1 - g.y);
  vec3 c = at(img, p);
  if (useCaps == 1) { vec4 s = texelFetch(caps, p, 0); c = mix(c, s.rgb, s.a); }
  if (useBurn == 1) { vec3 b = at(burn, p); vec3 sc = 1.0 - (1.0 - c) * (1.0 - b); c = c + (sc - c) * burnOp; }
  o = vec4(c, 1.0); }`;

function compileFxShader(r, e, t) {
  let i = r.createShader(e);
  r.shaderSource(i, t);
  r.compileShader(i);
  if (!r.getShaderParameter(i, r.COMPILE_STATUS)) {
    throw new Error("fx shader: " + r.getShaderInfoLog(i));
  }
  return i;
}

function linkFxProgram(r, e) {
  let t = r.createProgram();
  r.attachShader(t, compileFxShader(r, r.VERTEX_SHADER, VS_FX));
  r.attachShader(t, compileFxShader(r, r.FRAGMENT_SHADER, e));
  r.bindAttribLocation(t, 0, "p");
  r.linkProgram(t);
  if (!r.getProgramParameter(t, r.LINK_STATUS)) {
    throw new Error("fx link: " + r.getProgramInfoLog(t));
  }
  let i = {};
  let n = r.getProgramParameter(t, r.ACTIVE_UNIFORMS);
  for (let s = 0; s < n; s++) {
    let a = r.getActiveUniform(t, s).name.replace(/\[0\]$/, "");
    i[a] = r.getUniformLocation(t, a);
  }
  return {
    p: t,
    u: i,
  };
}

export var EffectsRenderer = class {
  constructor(e) {
    this.pipe = e;
    let t = (this.gl = e.gl);
    this.W = e.W;
    this.H = e.H;
    this.pr = {};
    for (let [n, s] of Object.entries({
      grade: FS_GRADE,
      tmix: FS_TMIX,
      shift: FS_SHIFT,
      geom: FS_GEOM,
      box: FS_BOX,
      eq: FS_EQ,
      ghost: FS_GHOST,
      bands: FS_BANDS,
      fin: FS_FIN,
    })) {
      this.pr[n] = linkFxProgram(t, s);
    }
    let i = () => {
      let n = e.tex();
      t.texImage2D(t.TEXTURE_2D, 0, t.RGBA8, this.W, this.H, 0, t.RGBA, t.UNSIGNED_BYTE, null);
      let s = t.createFramebuffer();
      t.bindFramebuffer(t.FRAMEBUFFER, s);
      t.framebufferTexture2D(t.FRAMEBUFFER, t.COLOR_ATTACHMENT0, t.TEXTURE_2D, n, 0);
      return {
        t: n,
        fb: s,
      };
    };
    this.hist = [0, 1, 2, 3, 4, 5].map(i);
    this.ping = [i(), i()];
    this.burnTex = e.tex();
    this.resetChunk();
  }
  resetChunk() {
    this.nGraded = 0;
  }
  run(e, t, i, n) {
    let s = this.gl;
    let a = this.pr[e];
    s.bindFramebuffer(s.FRAMEBUFFER, n ? n.fb : null);
    s.viewport(0, 0, this.W, this.H);
    s.useProgram(a.p);
    s.uniform2f(a.u.size, this.W, this.H);
    t.forEach(([o, c, u], l) => {
      s.activeTexture(s.TEXTURE0 + l);
      s.bindTexture(u || s.TEXTURE_2D, c);
      s.uniform1i(a.u[o], l);
    });
    if (i) {
      i(a.u, s);
    }
    s.drawArrays(s.TRIANGLE_STRIP, 0, 4);
    s.activeTexture(s.TEXTURE0);
  }
  step(e, t, i = []) {
    let n = this.ping[this.cur === this.ping[0] ? 1 : 0];
    this.run(e, [["img", this.cur.t], ...i], t, n);
    this.cur = n;
  }
  draw(e, t, i, n, s) {
    let a = this.gl;
    let o = this.pipe;
    let c = this.W;
    let u = this.H;
    let l = o.scale(e, t);
    let d = n ? o.scale(n, 0, "Dub") : null;
    let f = this.hist[this.nGraded % 6];
    this.run(
      "grade",
      [
        ["img", l.t],
        ["broll", o.brollTex],
        ["dub", d ? d.t : l.t],
        ["lut", o.lutTex, a.TEXTURE_3D],
      ],
      (m) => {
        a.uniform1i(m.useBroll, o.hasBroll ? 1 : 0);
        a.uniform1f(m.brollAlpha, o.brollAlpha || 1);
        a.uniform1i(m.useDub, d ? 1 : 0);
        a.uniform1f(m.dubOp, i.dub ? i.dub.op : 0);
        a.uniform1f(m.lutN, o.lutN);
        a.uniform1i(m.useLut, o.lutN ? 1 : 0);
      },
      f,
    );
    if (this.nGraded === 0) {
      for (let m = 1; m < 6; m++) {
        this.copy(f, this.hist[m]);
      }
    }
    this.nGraded++;
    this.cur = f;
    if (i.blur >= 2) {
      let m = i.blur;
      let p = [];
      for (let y = 0; y < m; y++) {
        p.push(this.hist[(this.nGraded - 1 - y + 600) % 6]);
      }
      let b = this.ping[0];
      this.run(
        "tmix",
        p.map((y, S) => ["h" + S, y.t]),
        (y) => a.uniform1i(y.n, m),
        b,
      );
      this.cur = b;
    } else {
      this.copy(f, this.ping[0]);
      this.cur = this.ping[0];
    }
    if (i.shift) {
      this.step("shift", (m) => a.uniform1i(m.s, i.shift));
    }
    if (i.roll) {
      this.geom(i.roll);
    }
    if (i.zoom) {
      this.geom(i.zoom);
      if (i.zoom.blur) {
        this.box(i.zoom.blur, i.zoom.blur);
      }
    }
    if (i.eq) {
      for (let m of i.eq) {
        this.step("eq", (p) => {
          a.uniform1f(p.bright, m.bright || 0);
          a.uniform1f(p.sat, m.sat == null ? 1 : m.sat);
        });
      }
    }
    if (i.ghost) {
      this.step("ghost", (m) => {
        a.uniform2i(m.off, i.ghost.dx, i.ghost.dy);
        a.uniform1f(m.op, i.ghost.op);
      });
    }
    if (i.glitch) {
      let m = i.glitch.bands;
      this.step("bands", (p) => {
        a.uniform1i(p.nb, m.length);
        for (let b = 0; b < 3; b++) {
          let y = m[b] || {
            y: 0,
            h: 0,
            dx: 0,
          };
          a.uniform3i(p["b" + b], y.y, y.h, y.dx);
        }
      });
      this.step("shift", (p) => a.uniform1i(p.s, i.glitch.shift));
    }
    if (i.whip) {
      this.geom(i.whip);
      for (let m of i.whip.blurs) {
        this.box(m, m);
      }
    }
    if (s) {
      a.bindTexture(a.TEXTURE_2D, this.burnTex);
      a.texImage2D(a.TEXTURE_2D, 0, a.RGBA8, a.RGBA, a.UNSIGNED_BYTE, s);
    }
    o.bindOutput();
    let h = o.nv12 ? o.fbC : null;
    this.run(
      "fin",
      [
        ["img", this.cur.t],
        ["caps", o.capTex],
        ["burn", this.burnTex],
      ],
      (m) => {
        a.uniform1i(m.useCaps, o.hasCaps ? 1 : 0);
        a.uniform1i(m.useBurn, s ? 1 : 0);
        a.uniform1f(m.burnOp, i.burn ? i.burn.op : 0);
      },
      h,
    );
  }
  geom(e) {
    this.step("geom", (t, i) => {
      i.uniform2f(t.sc, e.sw / this.W, e.sh / this.H);
      i.uniform2f(t.scaled, e.sw, e.sh);
      i.uniform2f(t.crop, e.cx, e.cy);
      i.uniform1f(t.ang, e.ang || 0);
    });
  }
  box(e, t) {
    if (e) {
      this.step("box", (i, n) => {
        n.uniform1i(i.r, e);
        n.uniform2i(i.dir, 1, 0);
      });
    }
    if (t) {
      this.step("box", (i, n) => {
        n.uniform1i(i.r, t);
        n.uniform2i(i.dir, 0, 1);
      });
    }
  }
  copy(e, t) {
    let i = this.gl;
    i.bindFramebuffer(i.READ_FRAMEBUFFER, e.fb);
    i.bindFramebuffer(i.DRAW_FRAMEBUFFER, t.fb);
    i.blitFramebuffer(0, 0, this.W, this.H, 0, 0, this.W, this.H, i.COLOR_BUFFER_BIT, i.NEAREST);
    i.bindFramebuffer(i.READ_FRAMEBUFFER, null);
    i.bindFramebuffer(i.DRAW_FRAMEBUFFER, null);
  }
};
