var evenRound = (r) => {
  let e = Math.round(r);
  return e % 2 ? e - 1 : e;
};

var clamp01 = (r) => Math.max(0, Math.min(1, r));

export function effectsAt(r, e, t, i, n) {
  let s = r.fx && typeof r.fx == "object" ? r.fx : {};
  let a = r.frames;
  let o = Math.max(0.05, a / t);
  let c = e / t;
  let u = {};
  u.blur = Math.max(0, Math.min(6, Math.round(Number(s.motionBlur) || 0)));
  u.shift = Math.max(0, Math.min(8, Math.round(Number(s.rgbShift) || 0)));
  if (s.roll && typeof s.roll == "object") {
    let d = Math.max(-45, Math.min(45, Number(s.roll.deg) || 8));
    let f = 1 + Math.min(0.45, (Math.abs(d) / 45) * 0.4);
    let h = evenRound(i * f);
    let m = evenRound(n * f);
    u.roll = {
      sw: h,
      sh: m,
      cx: Math.floor((h - i) / 2),
      cy: Math.floor((m - n) / 2),
      ang: (((d * Math.PI) / 180) * c) / o,
    };
  }
  if (s.zoomBlur && typeof s.zoomBlur == "object") {
    let d = s.zoomBlur;
    let f = Math.max(0.05, Math.min(0.6, Number(d.amount) || 0.25));
    let h = Math.max(1, Math.min(20, Math.round(Number(d.blur) || 6)));
    let m = Number.isFinite(Number(d.dur)) ? Math.min(Math.max(0.06, Number(d.dur)), o * 0.5) : 0;
    let p = m > 0 ? m : o;
    let b = m > 0 ? 1 - Math.min(c, p) / p : Math.min(c, p) / p;
    if (m > 0 ? c < m : true) {
      let S = Math.trunc(i * (1 + f * b));
      let _ = Math.trunc(n * (1 + f * b));
      let T = m > 0 ? 1 : 0;
      let x = Math.trunc(i * (1 + f * T));
      let E = Math.trunc(n * (1 + f * T));
      let C = Math.min(Math.trunc((x - i) / 2), S - i) & -2;
      let P = Math.min(Math.trunc((E - n) / 2), _ - n) & -2;
      u.zoom = {
        sw: S,
        sh: _,
        cx: Math.max(0, C),
        cy: Math.max(0, P),
        ang: 0,
        blur: h,
      };
    }
  }
  let l = [];
  if (s.flash && typeof s.flash == "object") {
    let d = Math.min(Math.max(0.05, Number(s.flash.dur) || 0.15), o * 0.5);
    let f = Math.max(0.2, Math.min(1, Number(s.flash.amount) || 0.85));
    let h = Math.max(0, 1 - c / d);
    l.push({
      bright: f * h,
      sat: 1 - f * 0.8 * h,
    });
  }
  if (s.drain && typeof s.drain == "object") {
    let d = Math.min(Math.max(0.08, Number(s.drain.dur) || 0.22), o * 0.6);
    l.push({
      bright: 0,
      sat: 1 - clamp01((c - (o - d)) / d),
    });
  }
  if (l.length) {
    u.eq = l;
  }
  if (s.ghost && typeof s.ghost == "object") {
    let d = s.ghost;
    let f = (b, y) => (Number.isFinite(Number(b)) ? Number(b) : y);
    let h = Math.max(0.05, Math.min(0.6, f(d.opacity, 0.35)));
    let m = Number.isFinite(Number(d.dur)) ? Math.min(Math.max(0.06, Number(d.dur)), o * 0.5) : 0;
    let p = m > 0 ? m : o;
    if (!(m > 0) || c < m) {
      let b = Math.min(c, p) / p;
      u.ghost = {
        dx: Math.trunc(i * f(d.driftX, 0.03) * b),
        dy: Math.trunc(n * f(d.driftY, 0.012) * b),
        op: h,
      };
    }
  }
  if (s.glitch && typeof s.glitch == "object" && Array.isArray(s.glitch.bands) && s.glitch.bands.length) {
    let d = s.glitch;
    let f = Math.min(Math.max(0.04, Number(d.dur) || 0.12), o * 0.5);
    if (c < f) {
      let h = d.bands
        .map((m) => {
          let p = Math.max(2, evenRound(n * Number(m.h)));
          return {
            y: Math.max(0, Math.min(n - p, evenRound(n * Number(m.y)))),
            h: p,
            dx: evenRound(i * Number(m.dx)),
          };
        })
        .filter((m) => m.h >= 2 && m.h <= n)
        .slice(0, 3);
      u.glitch = {
        bands: h,
        shift: Math.max(1, Math.min(20, Math.round(Number(d.shift) || 8))),
      };
    }
  }
  if (s.whip && typeof s.whip == "object" && (s.whip.edge === "in" || s.whip.edge === "out")) {
    let d = s.whip;
    let f = Math.min(Math.max(0.05, Number(d.dur) || 0.12), o * 0.5);
    let h = Number(d.dir) < 0 ? -1 : 1;
    let m = evenRound(i * 1.12);
    let p = evenRound(n * 1.12);
    let b = d.edge === "out" ? clamp01((c - (o - f)) / f) : 1 - clamp01(c / f);
    let S = (
      d.edge === "out"
        ? [
            [8, o - f],
            [14, o - f * 0.6],
            [24, o - f * 0.3],
          ]
        : [
            [8, f],
            [14, f * 0.6],
            [24, f * 0.3],
          ]
    )
      .filter(([, T]) => (d.edge === "out" ? c > T : c < T))
      .map(([T]) => T);
    let _ = Math.trunc((m - i) / 2 + ((m - i) / 2) * h * b) & -2;
    u.whip = {
      sw: m,
      sh: p,
      cx: _,
      cy: Math.trunc((p - n) / 2) & -2,
      ang: 0,
      blurs: S,
    };
  }
  if (s.burn && typeof s.burn == "object" && s.burn.file) {
    let d = Math.min(Math.max(0.1, Number(s.burn.dur) || 0.45), o * 0.6);
    let f = Math.max(0.05, Math.min(1, Number(s.burn.opacity) || 0.28));
    let h = Math.round((o - d) * t);
    if (e >= h) {
      u.burn = {
        file: String(s.burn.file).replace(/[^a-zA-Z0-9._-]/g, ""),
        frame: e - h,
        op: f,
      };
    }
  }
  if (s.dub && typeof s.dub == "object" && s.dub.url) {
    u.dub = {
      url: s.dub.url,
      startSec: Math.max(0, Number(s.dub.startSec) || 0),
      op: Math.max(0.2, Math.min(0.8, Number(s.dub.opacity) || 0.5)),
      t: c,
    };
  }
  return u;
}

export function hasEffects(r) {
  let e = r.fx && typeof r.fx == "object" ? r.fx : {};
  return Object.keys(e).length > 0;
}
