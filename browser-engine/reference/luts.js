function parseCube(r) {
  let e = 0;
  let t = [];
  for (let i of String(r).split(/\r?\n/)) {
    let n = i.trim();
    if (!n || n.startsWith("#")) {
      continue;
    }
    if (/^LUT_3D_SIZE/i.test(n)) {
      e = parseInt(n.split(/\s+/)[1], 10);
      continue;
    }
    if (/^(TITLE|DOMAIN_MIN|DOMAIN_MAX|LUT_1D_SIZE)/i.test(n)) {
      continue;
    }
    let s = n.split(/\s+/).map(Number);
    if (s.length >= 3 && s.every((a) => Number.isFinite(a))) {
      t.push(s[0], s[1], s[2]);
    }
  }
  return !e || t.length !== e * e * e * 3
    ? null
    : {
        size: e,
        data: Float32Array.from(t),
      };
}

function sampleLut(r, e, t, i) {
  let n = r.size;
  let s = n - 1;
  let a = r.data;
  let o = (E) => (E < 0 ? 0 : E > 1 ? 1 : E);
  let c = o(e) * s;
  let u = o(t) * s;
  let l = o(i) * s;
  let d = Math.floor(c);
  let f = Math.floor(u);
  let h = Math.floor(l);
  let m = Math.min(d + 1, s);
  let p = Math.min(f + 1, s);
  let b = Math.min(h + 1, s);
  let y = c - d;
  let S = u - f;
  let _ = l - h;
  let T = (E, C, P) => ((P * n + C) * n + E) * 3;
  let x = [0, 0, 0];
  for (let E = 0; E < 3; E++) {
    let C = a[T(d, f, h) + E] * (1 - y) + a[T(m, f, h) + E] * y;
    let P = a[T(d, p, h) + E] * (1 - y) + a[T(m, p, h) + E] * y;
    let v = a[T(d, f, b) + E] * (1 - y) + a[T(m, f, b) + E] * y;
    let R = a[T(d, p, b) + E] * (1 - y) + a[T(m, p, b) + E] * y;
    let F = C * (1 - S) + P * S;
    let D = v * (1 - S) + R * S;
    x[E] = F * (1 - _) + D * _;
  }
  return x;
}

function combineLuts(r, e) {
  let t = Math.max(r.size, e.size, 33);
  let i = t - 1;
  let n = new Float32Array(t * t * t * 3);
  let s = 0;
  for (let a = 0; a < t; a++) {
    for (let o = 0; o < t; o++) {
      for (let c = 0; c < t; c++) {
        let u = sampleLut(r, c / i, o / i, a / i);
        let l = sampleLut(e, u[0], u[1], u[2]);
        n[s++] = +l[0].toFixed(6);
        n[s++] = +l[1].toFixed(6);
        n[s++] = +l[2].toFixed(6);
      }
    }
  }
  return {
    size: t,
    data: n,
  };
}

var FOOTAGE_LUTS = {
  sony: "sony-slog3.cube",
  canon: "canon-clog.cube",
};

var LOOK_LUTS = {
  wolf: "wolf-2383.cube",
  luxury: "luxury-vlog.cube",
  kodak6: "kodak-fpe-06.cube",
  kodak7: "kodak-fpe-07.cube",
  movie3: "pro-movie-03.cube",
  movie5: "pro-movie-05.cube",
  screen2: "screen-style-02.cube",
  screen3: "screen-style-03.cube",
  timeless: "timeless.cube",
};

var lutCache = new Map();

export async function loadGrade(r, e, t) {
  let i = FOOTAGE_LUTS[r] || null;
  let n = !e || e === "none" ? null : LOOK_LUTS[e] || LOOK_LUTS.wolf;
  let s = i + "|" + n;
  if (lutCache.has(s)) {
    return lutCache.get(s);
  }
  let a = async (l) => {
    if (!l) {
      return null;
    }
    let d = await t(l);
    return d ? parseCube(d) : null;
  };
  let [o, c] = await Promise.all([a(i), a(n)]);
  let u = o && c ? combineLuts(o, c) : o || c || null;
  lutCache.set(s, u);
  return u;
}
