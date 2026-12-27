var BEATS_PER_BAR = 4;

export var PACE_BARS = {
  calm: 4,
  normal: 2,
  fast: 1,
};

var MIN_SHOT = 0.7;

var FALLBACK_CUT_SEC = 2;

var EDGE_PAD = 0.15;

function cutPoints(r, e, t, i) {
  let n = PACE_BARS[t] || PACE_BARS.normal;
  let s = frameSnapper(i);
  let a = [0];
  if (!r || !(r.bpm > 0)) {
    for (let d = FALLBACK_CUT_SEC; d < e; d += FALLBACK_CUT_SEC) {
      a.push(s(d));
    }
    return {
      points: cleanPoints(a, e),
      bars: n,
      gridded: false,
      barSec: null,
    };
  }
  let c = (60 / r.bpm) * BEATS_PER_BAR;
  let u = c * n;
  let l = Number(r.phase) || 0;
  for (let d = l; d > 0; d -= u) {
    if (d > MIN_SHOT) {
      a.push(s(d));
    }
  }
  for (let d = l; d < e; d += u) {
    if (d > 0) {
      a.push(s(d));
    }
  }
  return {
    points: cleanPoints(a, e),
    bars: n,
    gridded: true,
    barSec: c,
  };
}

function cleanPoints(r, e) {
  let t = [];
  for (let i of Array.from(new Set(r)).sort((n, s) => n - s)) {
    if (i >= e) {
      break;
    }
    if (!t.length || i - t[t.length - 1] >= MIN_SHOT) {
      t.push(i);
    }
  }
  for (; t.length > 1 && e - t[t.length - 1] < MIN_SHOT;) {
    t.pop();
  }
  return t.length ? t : [0];
}

var round3 = (r) => Math.round(r * 1e3) / 1e3;

var round6 = (r) => Math.round(r * 1e6) / 1e6;

var frameSnapper = (r) => {
  let e = Number(r) > 0 ? Number(r) : 30;
  return (t) => Math.round(t * e) / e;
};

var clipTimeFor = (r, e, t) => e - (r.offset + (t || 0));

function activityBetween(r, e, t) {
  let i = r.activity;
  if (!Array.isArray(i) || !i.length) {
    return 4.5;
  }
  let n = Math.max(0, Math.floor(e));
  let s = Math.min(i.length - 1, Math.ceil(t) - 1);
  if (s < n) {
    return i[Math.min(i.length - 1, Math.max(0, n))] || 0;
  }
  let a = 0;
  let o = 0;
  for (let c = n; c <= s; c++) {
    a += Number(i[c]) || 0;
    o++;
  }
  return o ? a / o : 4.5;
}

function crossesCut(r, e, t) {
  return !Array.isArray(r.cuts) || !r.cuts.length ? false : r.cuts.some((i) => i > e + 0.1 && i < t - 0.1);
}

var UNUSED_BONUS = 420;

function repeatPenalty(r, e, t) {
  let i = e.lastClipId === r.id ? e.runLength : 0;
  let n = 250 * i * i + (e.used.get(r.id) || 0) * 12;
  if (!e.used.get(r.id)) {
    n -= UNUSED_BONUS;
  }
  if (e.lastClipId === r.id && Math.abs(t - e.lastOut) > 0.05) {
    n += 700;
  }
  return n;
}

function overlapsUsed(r, e, t, i) {
  let n = r.spans.get(e);
  return n ? n.some(([s, a]) => t < a - 0.05 && i > s + 0.05) : false;
}

function markUsed(r, e, t, i) {
  let n = r.spans.get(e) || [];
  n.push([t, i]);
  r.spans.set(e, n);
}

function candidatesFor(r, e, t, i, n) {
  let s = [];
  let a = t - e;
  for (let o of r) {
    if (o.klass === "free" || !Number.isFinite(o.offset)) {
      continue;
    }
    let c = [0];
    if (o.klass === "shift" && n > 0) {
      for (let u = 1; u <= 8; u++) {
        c.push(u * n);
        c.push(-u * n);
      }
    }
    for (let u of c) {
      let l = clipTimeFor(o, e, u);
      if (l < EDGE_PAD) {
        continue;
      }
      let d = o.duration - EDGE_PAD - l;
      if (d < MIN_SHOT) {
        continue;
      }
      let f = Math.min(t, e + d);
      if (f - e < MIN_SHOT) {
        continue;
      }
      let h = l;
      let m = clipTimeFor(o, f, u);
      if (crossesCut(o, h, m) || (o.klass === "shift" && overlapsUsed(i, o.id, h, m))) {
        continue;
      }
      let p = o.klass === "locked" ? 1e3 : 600;
      if (u !== 0) {
        p -= 450 + Math.abs(u) * 20;
      }
      p += activityBetween(o, h, m) * 10;
      p -= repeatPenalty(o, i, h);
      p -= (i.used.get(o.id) || 0) * 12;
      s.push({
        clip: o,
        shift: u,
        from: h,
        to: m,
        score: p,
        klass: o.klass,
        endsAt: f,
      });
      break;
    }
  }
  for (let o of r) {
    if (o.klass !== "free") {
      continue;
    }
    let c = Math.min(a, o.duration - EDGE_PAD * 2);
    if (c < MIN_SHOT) {
      continue;
    }
    let u = i.heads.get(o.id) || 0;
    let l = null;
    let d = -99;
    let f = false;
    let h = o.duration - c - EDGE_PAD;
    for (let y = 0; y < 6; y++) {
      let S = u + y * c;
      if (S > h) {
        break;
      }
      if (crossesCut(o, S, S + c)) {
        continue;
      }
      let _ = overlapsUsed(i, o.id, S, S + c);
      let T = activityBetween(o, S, S + c) - (_ ? 6 : 0);
      if (T > d) {
        d = T;
        l = S;
        f = _;
      }
    }
    let m = false;
    if (l === null) {
      l = EDGE_PAD;
      if (l > h) {
        continue;
      }
      d = activityBetween(o, l, l + c);
      m = true;
      f = true;
    }
    let p = 200 + Math.max(0, d) * 10;
    let b = i.recycled.get(o.id) || 0;
    if (f || m) {
      p -= Math.min(4e3, 700 + 500 * b * b);
    }
    if (o.risky) {
      p -= 5e3;
    }
    p -= repeatPenalty(o, i, l);
    s.push({
      clip: o,
      shift: 0,
      from: l,
      to: l + c,
      score: p,
      klass: "free",
      endsAt: e + c,
    });
  }
  return s.sort((o, c) => c.score - o.score);
}

export function planMusicVideo(r) {
  let { beat: e, songDuration: t, clips: i, pace: n, fps: s } = r;
  let a = t;
  let o = (i || []).filter((p) => p && p.duration > 0);
  if (!o.length) {
    return {
      edl: [],
      videoDuration: 0,
      warnings: ["No usable footage."],
      stats: {},
    };
  }
  let c = frameSnapper(s);
  a = c(a);
  let u = cutPoints(e, a, n, s);
  let l = {
    lastClipId: null,
    runLength: 0,
    lastOut: -99,
    used: new Map(),
    recycled: new Map(),
    heads: new Map(),
    spans: new Map(),
  };
  let d = [];
  let f = [];
  let h = null;
  for (let p = 0; p < u.points.length; p++) {
    let b = u.points[p];
    let y = p + 1 < u.points.length ? u.points[p + 1] : a;
    if (y - b < MIN_SHOT / 2) {
      continue;
    }
    let S = b;
    let _ = 0;
    for (; y - S >= MIN_SHOT / 2 && _++ < 16;) {
      let T = S;
      let x = y;
      let E = candidatesFor(o, T, x, l, u.barSec);
      if (!E.length) {
        let se = Math.max(1 / (Number(s) > 0 ? Number(s) : 30), 0.033) * 8;
        for (let oe = c(x - se); oe >= T + MIN_SHOT; oe = c(oe - se)) {
          let Te = candidatesFor(o, T, oe, l, u.barSec);
          if (Te.length) {
            E = Te;
            x = oe;
            break;
          }
        }
      }
      if (!E.length) {
        h = round3(T);
        break;
      }
      if (E.length <= 1) {
        f.push({
          s: T,
          e: x,
          count: E.length,
        });
      }
      let C = Number(r.fps) > 0 ? Number(r.fps) : 30;
      let P = (se) => Math.floor(se * C + 1e-6) / C;
      let v = (se) => P(Math.max(0, se.clip.duration - EDGE_PAD - se.from));
      let R = E.filter((se) => {
        let oe = v(se);
        return oe >= x - T - 0.001 || x - T - oe >= MIN_SHOT;
      });
      let F = (R.length ? R : E)[0];
      if (Number.isFinite(F.endsAt) && F.endsAt < x - 0.001) {
        let se = u.barSec ? u.barSec / BEATS_PER_BAR : 0;
        let oe = F.endsAt;
        if (se > 0) {
          let Ae = (e && Number(e.phase)) || 0;
          let Y = Math.floor((F.endsAt - Ae) / se);
          let ge = Ae + Y * se;
          if (ge > T + MIN_SHOT) {
            oe = ge;
          }
        }
        let Te = c(oe);
        if (Te > T + MIN_SHOT && Te < x - 0.001) {
          x = Te;
        } else if (F.endsAt < x - MIN_SHOT) {
          x = c(F.endsAt);
        } else {
          let Ae = E.find((Y) => !Number.isFinite(Y.endsAt) || Y.endsAt >= x - 0.001);
          if (Ae) {
            F = Ae;
          }
        }
      }
      let D = Number(r.fps) > 0 ? Number(r.fps) : 30;
      let H = (se) => Math.floor(se * D + 1e-6) / D;
      let L = x - T;
      let V = H(Math.max(0, F.clip.duration - EDGE_PAD - F.from));
      if (L > V) {
        L = V;
        x = c(T + L);
      }
      if (L < MIN_SHOT / 2) {
        S = x;
        continue;
      }
      F.to = F.from + L;
      let Q = d[d.length - 1];
      if (Q && Q.clipId === F.clip.id && Math.abs(Q.out - F.from) < 0.05) {
        Q.songOut = round6(x);
        Q.out = round6(F.to);
        Q.held = true;
      } else {
        d.push({
          clipId: F.clip.id,
          url: F.clip.url,
          in: round6(F.from),
          out: round6(F.to),
          songIn: round6(T),
          songOut: round6(x),
          klass: F.klass,
          jump: l.lastClipId === F.clip.id,
          ...(F.clip.risky
            ? {
                risky: true,
              }
            : {}),
          shift: round3(F.shift || 0),
          activity: Math.round(activityBetween(F.clip, F.from, F.to) * 10) / 10,
        });
      }
      if (overlapsUsed(l, F.clip.id, F.from, F.to)) {
        l.recycled.set(F.clip.id, (l.recycled.get(F.clip.id) || 0) + 1);
      }
      markUsed(l, F.clip.id, F.from, F.to);
      l.runLength = l.lastClipId === F.clip.id ? l.runLength + 1 : 1;
      l.lastClipId = F.clip.id;
      l.lastOut = F.to;
      l.used.set(F.clip.id, (l.used.get(F.clip.id) || 0) + 1);
      if (F.klass === "free") {
        l.heads.set(F.clip.id, F.to);
      }
      S = x;
    }
    if (h !== null) {
      break;
    }
  }
  let m = d.length ? round6(d[d.length - 1].songOut) : 0;
  return {
    edl: d,
    videoDuration: m,
    warnings: planWarnings(o, d, f, u, a, h),
    stats: {
      ...planStats(o, d, u, a),
      truncatedAt: h,
      videoDuration: m,
    },
  };
}

function planWarnings(r, e, t, i, n, s) {
  let a = [];
  if (!i.gridded) {
    a.push(
      "Couldn't find a steady beat in this track, so cuts are evenly spaced instead of landing on the music.",
    );
  }
  if (s !== null) {
    a.push(
      "Your footage runs out at " +
        clock(s) +
        ", so the video ends there and the song is trimmed to match. Shoot more b-roll to fill the rest \u2014 it doesn't need the track playing, anything cutaway works.",
    );
  }
  let o = r.filter((h) => h.klass === "locked").length;
  let c = r.filter((h) => h.klass === "shift").length;
  let u = r.filter((h) => h.klass === "free").length;
  if (!o && !c) {
    a.push(
      "Nothing in this footage could be matched to the song, so it's cut as a montage. If someone is singing on camera, film with the track playing out loud and upload that same file.",
    );
  }
  let l = [];
  for (let h of t.sort((m, p) => m.s - p.s)) {
    let m = l[l.length - 1];
    if (m && h.s - m.e < 0.05) {
      m.e = h.e;
      m.count = Math.min(m.count, h.count);
    } else {
      l.push({
        ...h,
      });
    }
  }
  for (let h of l) {
    if (!(h.e - h.s < 4)) {
      a.push(
        "Thin coverage from " +
          clock(h.s) +
          " to " +
          clock(h.e) +
          (h.count === 0
            ? " \u2014 nothing could cover it, so a shot is held."
            : " \u2014 only one angle was available, so the cutting goes flat.") +
          " More b-roll is the fix.",
      );
    }
  }
  let d = r.filter((h) => h.risky && e.some((m) => m.clipId === h.id));
  if (d.length) {
    a.push(
      d.length +
        " clip" +
        (d.length > 1 ? "s have" : " has") +
        " someone singing, but the song couldn't be heard clearly enough to place " +
        (d.length > 1 ? "them" : "it") +
        ". Used anyway to fill the video, so the lips may not match there. Re-film with the track louder, or closer to the speaker.",
    );
  }
  let f = r.filter((h) => !e.some((m) => m.clipId === h.id));
  if (f.length) {
    a.push(
      f.length +
        " clip" +
        (f.length > 1 ? "s" : "") +
        " didn't make the edit. Usually too short, or the same angle as something stronger.",
    );
  }
  if (u === 0 && r.length > 1) {
    a.push(
      "Every clip is locked to a position in the song, so there's nothing free to cut away to. B-roll is what makes the edit feel fast.",
    );
  }
  return a;
}

function planStats(r, e, t, i) {
  let n = e.filter((o) => o.held).length;
  let s = {
    locked: 0,
    shift: 0,
    free: 0,
  };
  let a = 0;
  for (let o of e) {
    s[o.klass] = (s[o.klass] || 0) + 1;
    if (o.klass === "locked") {
      a += o.songOut - o.songIn;
    }
  }
  return {
    shots: e.length,
    cutPoints: t.points.length,
    held: n,
    bars: t.bars,
    gridded: t.gridded,
    byClass: s,
    lockedShare: i > 0 ? Math.round((100 * a) / i) : 0,
    meanShotSec: e.length ? round3(e.reduce((o, c) => o + (c.songOut - c.songIn), 0) / e.length) : 0,
  };
}

function clock(r) {
  let e = Math.floor(r / 60);
  let t = Math.floor(r % 60);
  return e + ":" + String(t).padStart(2, "0");
}
