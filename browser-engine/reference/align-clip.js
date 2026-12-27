export var ALIGN_RATE = 22050;

var FFT_SIZE = 1024;

var HOP = 256;

var FRAMES_PER_SEC = ALIGN_RATE / HOP;

var BANDS = 40;

var BAND_LOW_HZ = 150;

var BAND_HIGH_HZ = 5e3;

var WHITEN_SEC = 1.5;

var DETREND_SEC = 2;

var MIN_OVERLAP_SEC = 6;

var MAX_DRIFT_SEC = 0.1;

var MIN_CORRELATION = 0.25;

export var MIN_CLIP_SEC = 3;

function fft(r, e, t) {
  let i = r.length;
  for (let n = 1, s = 0; n < i; n++) {
    let a = i >> 1;
    for (; s & a; a >>= 1) {
      s ^= a;
    }
    s ^= a;
    if (n < s) {
      let o = r[n];
      r[n] = r[s];
      r[s] = o;
      o = e[n];
      e[n] = e[s];
      e[s] = o;
    }
  }
  for (let n = 2; n <= i; n <<= 1) {
    let s = ((t ? 2 : -2) * Math.PI) / n;
    let a = Math.cos(s);
    let o = Math.sin(s);
    for (let c = 0; c < i; c += n) {
      let u = 1;
      let l = 0;
      for (let d = 0; d < n / 2; d++) {
        let f = r[c + d];
        let h = e[c + d];
        let m = r[c + d + n / 2];
        let p = e[c + d + n / 2];
        let b = m * u - p * l;
        let y = m * l + p * u;
        r[c + d] = f + b;
        e[c + d] = h + y;
        r[c + d + n / 2] = f - b;
        e[c + d + n / 2] = h - y;
        let S = u * a - l * o;
        l = u * o + l * a;
        u = S;
      }
    }
  }
  if (t) {
    for (let n = 0; n < i; n++) {
      r[n] /= i;
      e[n] /= i;
    }
  }
}

function movingAverage(r, e) {
  let t = r.length;
  let i = new Float64Array(t);
  if (e < 3 || t === 0) {
    return i;
  }
  e = Math.min(e, t);
  let n = e >> 1;
  let s = e - n - 1;
  let a = t + n + s;
  let o = new Float64Array(a + 1);
  for (let c = 0; c < a; c++) {
    let u = c < n ? 0 : c - n >= t ? t - 1 : c - n;
    o[c + 1] = o[c] + r[u];
  }
  for (let c = 0; c < t; c++) {
    i[c] = (o[c + e] - o[c]) / e;
  }
  return i;
}

function buildBands() {
  let r = [];
  let e = ALIGN_RATE / FFT_SIZE;
  let t = Math.pow(BAND_HIGH_HZ / BAND_LOW_HZ, 1 / BANDS);
  for (let i = 0; i < BANDS; i++) {
    let n = BAND_LOW_HZ * Math.pow(t, i);
    let s = BAND_LOW_HZ * Math.pow(t, i + 1);
    let a = Math.ceil(n / e);
    let o = Math.ceil(s / e);
    if (a < 0) {
      a = 0;
    }
    if (o > FFT_SIZE / 2 + 1) {
      o = FFT_SIZE / 2 + 1;
    }
    r.push([a, Math.max(a, o)]);
  }
  return r;
}

var BAND_BINS = buildBands();

var HANN = (() => {
  let r = new Float64Array(FFT_SIZE);
  for (let e = 0; e < FFT_SIZE; e++) {
    r[e] = 0.5 - 0.5 * Math.cos((2 * Math.PI * e) / (FFT_SIZE - 1));
  }
  return r;
})();

export function fingerprint(r) {
  if (!r || r.length < FFT_SIZE * 4) {
    return null;
  }
  let e = 1 + Math.floor((r.length - FFT_SIZE) / HOP);
  if (e < 8) {
    return null;
  }
  let t = new Float64Array(e * BANDS);
  let i = new Float64Array(FFT_SIZE);
  let n = new Float64Array(FFT_SIZE);
  for (let u = 0; u < e; u++) {
    let l = u * HOP;
    for (let d = 0; d < FFT_SIZE; d++) {
      i[d] = r[l + d] * HANN[d];
      n[d] = 0;
    }
    fft(i, n, false);
    for (let d = 0; d < BANDS; d++) {
      let [f, h] = BAND_BINS[d];
      if (h <= f) {
        continue;
      }
      let m = 0;
      for (let p = f; p < h; p++) {
        m += Math.sqrt(i[p] * i[p] + n[p] * n[p]);
      }
      t[u * BANDS + d] = m / (h - f);
    }
  }
  let s = Math.round(FRAMES_PER_SEC * WHITEN_SEC);
  let a = new Float64Array(e);
  for (let u = 0; u < BANDS; u++) {
    for (let d = 0; d < e; d++) {
      a[d] = t[d * BANDS + u];
    }
    let l = movingAverage(a, s);
    for (let d = 0; d < e; d++) {
      t[d * BANDS + u] = Math.log1p(4 * (a[d] / (l[d] + 1e-6)));
    }
  }
  let o = new Float64Array(e - 1);
  for (let u = 1; u < e; u++) {
    let l = 0;
    for (let d = 0; d < BANDS; d++) {
      let f = t[u * BANDS + d] - t[(u - 1) * BANDS + d];
      if (f > 0) {
        l += f;
      }
    }
    o[u - 1] = l;
  }
  let c = movingAverage(o, Math.round(FRAMES_PER_SEC * DETREND_SEC));
  for (let u = 0; u < o.length; u++) {
    o[u] -= c[u];
  }
  return o;
}

function correlate(r, e, t) {
  let i = r.length;
  let n = e.length;
  if (i < 8 || n < 8) {
    return null;
  }
  let s = Math.max(8, Math.min(t | 0, n, i));
  let a = 1;
  for (; a < i + n;) {
    a <<= 1;
  }
  let o = new Float64Array(a);
  let c = new Float64Array(a);
  let u = new Float64Array(a);
  let l = new Float64Array(a);
  for (let T = 0; T < i; T++) {
    o[T] = r[T];
  }
  for (let T = 0; T < n; T++) {
    u[T] = e[T];
  }
  fft(o, c, false);
  fft(u, l, false);
  for (let T = 0; T < a; T++) {
    let x = o[T];
    let E = c[T];
    let C = u[T];
    let P = -l[T];
    o[T] = x * C - E * P;
    c[T] = x * P + E * C;
  }
  fft(o, c, true);
  let d = new Float64Array(i + 1);
  let f = new Float64Array(i + 1);
  for (let T = 0; T < i; T++) {
    d[T + 1] = d[T] + r[T];
    f[T + 1] = f[T] + r[T] * r[T];
  }
  let h = new Float64Array(n + 1);
  let m = new Float64Array(n + 1);
  for (let T = 0; T < n; T++) {
    h[T + 1] = h[T] + e[T];
    m[T + 1] = m[T] + e[T] * e[T];
  }
  let p = -(n - s);
  let y = i - s - p + 1;
  if (y <= 0) {
    return null;
  }
  let S = new Int32Array(y);
  let _ = new Float64Array(y);
  for (let T = 0; T < y; T++) {
    let x = p + T;
    S[T] = x;
    let E = Math.max(0, Math.min(i, x));
    let C = Math.max(0, Math.min(i, x + n));
    let P = Math.max(0, Math.min(n, -x));
    let v = Math.max(0, Math.min(n, i - x));
    let R = C - E;
    if (R < s) {
      _[T] = -1 / 0;
      continue;
    }
    let F = x >= 0 ? o[x] : o[a + x];
    let D = d[C] - d[E];
    let H = f[C] - f[E];
    let L = h[v] - h[P];
    let V = m[v] - m[P];
    let Q = F - (D * L) / R;
    let se = Math.max(H - (D * D) / R, 1e-12);
    let oe = Math.max(V - (L * L) / R, 1e-12);
    let Te = Q / Math.sqrt(se * oe);
    _[T] = Number.isFinite(Te) ? Te : -1 / 0;
  }
  return {
    lags: S,
    r: _,
  };
}

function bestOffset(r, e, t) {
  let i = correlate(r, e, t || Math.round(MIN_OVERLAP_SEC * FRAMES_PER_SEC));
  if (!i) {
    return null;
  }
  let n = -1;
  let s = -1 / 0;
  for (let a = 0; a < i.r.length; a++) {
    if (i.r[a] > s) {
      s = i.r[a];
      n = a;
    }
  }
  return n < 0 || !Number.isFinite(s)
    ? null
    : {
        offset: i.lags[n] / FRAMES_PER_SEC,
        r: s,
        lags: i.lags,
        all: i.r,
      };
}

function topPeaks(r, e, t, i) {
  let n = Math.max(1, Math.round((i || 1) * FRAMES_PER_SEC));
  let s = Float64Array.from(e);
  let a = [];
  for (let o = 0; o < (t || 4); o++) {
    let c = -1;
    let u = -1 / 0;
    for (let l = 0; l < s.length; l++) {
      if (s[l] > u) {
        u = s[l];
        c = l;
      }
    }
    if (c < 0 || !Number.isFinite(u)) {
      break;
    }
    a.push({
      offset: r[c] / FRAMES_PER_SEC,
      r: u,
    });
    for (let l = Math.max(0, c - n); l < Math.min(s.length, c + n + 1); l++) {
      s[l] = -1 / 0;
    }
  }
  return a;
}

export function alignClip(r, e) {
  let t = bestOffset(r, e);
  if (!t) {
    return null;
  }
  let i = e.length >> 1;
  let n = Math.max(8, Math.round(Math.min(MIN_OVERLAP_SEC * FRAMES_PER_SEC, i * 0.5)));
  let s = bestOffset(r, e.slice(0, i), n);
  let a = bestOffset(r, e.slice(i), n);
  let o = s && a ? Math.abs(a.offset - s.offset - i / FRAMES_PER_SEC) : 1 / 0;
  let c = topPeaks(t.lags, t.all, 4, 1);
  let u = null;
  if (c.length >= 3) {
    let f = c.map((b) => b.offset).sort((b, y) => b - y);
    let h = [];
    for (let b = 1; b < f.length; b++) {
      h.push(f[b] - f[b - 1]);
    }
    let m = h.reduce((b, y) => b + y, 0) / h.length;
    let p = Math.sqrt(h.reduce((b, y) => b + (y - m) ** 2, 0) / h.length);
    if (m > 1 && p < 0.15 * m) {
      u = m;
    }
  }
  let l = o <= MAX_DRIFT_SEC && t.r >= MIN_CORRELATION;
  let d = l ? null : t.r < MIN_CORRELATION ? "no-music" : "halves-disagree";
  return {
    offset: Math.round(t.offset * 1e3) / 1e3,
    r: Math.round(t.r * 1e3) / 1e3,
    drift: Math.round(o * 1e3) / 1e3,
    locked: l,
    reason: d,
    loopPeriod: u,
    peaks: c.slice(1, 4).map((f) => ({
      offset: Math.round(f.offset * 100) / 100,
      r: Math.round(f.r * 100) / 100,
    })),
  };
}
