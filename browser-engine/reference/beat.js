import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from "mediabunny";
import { resample } from "./audio/resample.js";
import { mp3StartOffset } from "./audio/priming.js";

var BEAT_RATE = 8e3;

async function decodeForBeat(r, e) {
  let t = new Input({
    source: new BlobSource(r),
    formats: ALL_FORMATS,
  });
  try {
    let i = await t.getPrimaryAudioTrack();
    if (!i) {
      return null;
    }
    let n = Math.max(8, Math.min(180, e || 60));
    let s = await mp3StartOffset(i, r);
    let a = Math.max(0, await i.getFirstTimestamp()) + s;
    let o = 0;
    let c = null;
    for await (let h of new AudioSampleSink(i).samples(a, a + n)) {
      if (!c) {
        o = h.sampleRate;
        c = new Float32Array(Math.round(n * o));
      }
      let m = h.numberOfFrames;
      let p = h.numberOfChannels;
      let b = new Float32Array(m);
      let y = Math.round((h.timestamp - a) * o);
      for (let S = 0; S < p; S++) {
        h.copyTo(b, {
          planeIndex: S,
          format: "f32-planar",
        });
        for (let _ = 0; _ < m; _++) {
          let T = y + _;
          if (T >= 0 && T < c.length) {
            c[T] += b[_] / p;
          }
        }
      }
      h.close();
    }
    if (!c) {
      return null;
    }
    let u = await t.computeDuration();
    let l = Math.max(0, Math.min(c.length, Math.round((u - a) * o)));
    c = c.subarray(0, l);
    let d = o === BEAT_RATE ? c : resample(c, o, BEAT_RATE);
    let f = new Float32Array(d.length);
    for (let h = 0; h < d.length; h++) {
      f[h] = Math.max(-32768, Math.min(32767, Math.round(d[h] * 32768))) / 32768;
    }
    return f;
  } finally {
    try {
      t.dispose?.();
    } catch {}
  }
}

function onsetEnvelope(r, e) {
  let t = Math.floor(r.length / e);
  let i = new Float32Array(t);
  for (let a = 0; a < t; a++) {
    let o = 0;
    let c = a * e;
    for (let u = 0; u < e; u++) {
      let l = r[c + u] || 0;
      o += l * l;
    }
    i[a] = Math.sqrt(o / e);
  }
  let n = new Float32Array(t);
  for (let a = 1; a < t; a++) {
    n[a] = Math.max(0, i[a] - i[a - 1]);
  }
  let s = 0;
  for (let a = 0; a < t; a++) {
    if (n[a] > s) {
      s = n[a];
    }
  }
  if (s > 0) {
    for (let a = 0; a < t; a++) {
      n[a] /= s;
    }
  }
  return n;
}

function scoreTempo(r, e, t, i) {
  let n = 60 / t;
  let s = 0;
  let a = 0;
  let o = r.length / e;
  for (let c = i; c < o; c += n) {
    let u = Math.round(c * e);
    if (!(u < 1 || u >= r.length)) {
      s += Math.max(r[u - 1], r[u], r[u + 1] || 0);
      a++;
    }
  }
  return a ? s / Math.sqrt(a) : 0;
}

export async function findBeat(r, e, t) {
  let i = await decodeForBeat(r, t);
  if (!i || i.length < BEAT_RATE * 4) {
    return null;
  }
  let n = 128;
  let s = BEAT_RATE / n;
  let a = onsetEnvelope(i, n);
  let o = Number(e) > 0;
  let c = [];
  if (o) {
    let l = Number(e);
    for (let d of [0.5, 1, 2]) {
      let f = l * d;
      if (!(f < 50 || f > 190)) {
        for (let h = -12; h <= 12; h += 0.5) {
          c.push(f * (1 + h / 100));
        }
      }
    }
  } else {
    for (let l = 60; l <= 180; l += 0.5) {
      c.push(l);
    }
  }
  let u = null;
  for (let l of c) {
    let d = 60 / l;
    for (let f = 0; f < d; f += 0.01) {
      let h = scoreTempo(a, s, l, f);
      if (!u || h > u.score) {
        u = {
          bpm: l,
          phase: f,
          score: h,
        };
      }
    }
  }
  return !u || u.score <= 0
    ? null
    : {
        bpm: Math.round(u.bpm * 10) / 10,
        phase: Math.round(u.phase * 1e3) / 1e3,
      };
}
