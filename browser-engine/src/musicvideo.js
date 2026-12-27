import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from "mediabunny";
import { resample } from "./audio/resample.js";
import { mp3StartOffset, readLameInfo } from "./audio/priming.js";
import { findBeat } from "./beat.js";
import { ALIGN_RATE, fingerprint, MIN_CLIP_SEC, alignClip } from "./align-clip.js";
import { planMusicVideo, PACE_BARS } from "./musicvideo-plan.js";

var MV_FPS = 30;

var SONG_MAX_SEC = 600;

async function decodeForAlign(r, e) {
  let t = new Input({
    source: new BlobSource(r),
    formats: ALL_FORMATS,
  });
  try {
    let i = await t.getPrimaryAudioTrack();
    if (!i) {
      return null;
    }
    let n = await t.getPrimaryVideoTrack();
    let s =
      (n ? await n.getFirstTimestamp() : Math.max(0, await i.getFirstTimestamp())) +
      (await mp3StartOffset(i, r));
    let a = i.codec === "mp3" ? (await readLameInfo(r)).length / i.sampleRate : 0;
    if (a > 0) {
      e = e ? Math.min(e, a) : a;
    }
    let o = e ? s + e : 1 / 0;
    let c = 0;
    let u = [];
    let l = 0;
    for await (let m of new AudioSampleSink(i).samples(s, o)) {
      c = m.sampleRate;
      let p = m.numberOfFrames;
      let b = m.numberOfChannels;
      let y = new Float32Array(p);
      let S = new Float32Array(p);
      for (let _ = 0; _ < b; _++) {
        m.copyTo(y, {
          planeIndex: _,
          format: "f32-planar",
        });
        for (let T = 0; T < p; T++) {
          S[T] += y[T] / b;
        }
      }
      u.push({
        off: Math.round((m.timestamp - s) * c),
        mono: S,
      });
      l = Math.max(l, u.at(-1).off + p);
      m.close();
    }
    if (!c || !u.length) {
      return null;
    }
    if (e) {
      l = Math.min(l, Math.round(e * c));
    }
    let d = new Float32Array(Math.max(0, l));
    for (let m of u) {
      for (let p = 0; p < m.mono.length; p++) {
        let b = m.off + p;
        if (b >= 0 && b < d.length) {
          d[b] = m.mono[p];
        }
      }
    }
    let f = c === ALIGN_RATE ? d : resample(d, c, ALIGN_RATE);
    let h = 0;
    for (let m = 0; m < f.length; m++) {
      let p = Math.abs(f[m]);
      if (p > h) {
        h = p;
      }
    }
    if (h > 0) {
      for (let m = 0; m < f.length; m++) {
        f[m] /= h;
      }
    }
    return f;
  } catch {
    return null;
  } finally {
    try {
      t.dispose?.();
    } catch {}
  }
}

function normalizeTempo(r) {
  if (!r || !(r.bpm > 0)) {
    return r;
  }
  let e = r.bpm;
  for (; e > 140;) {
    e /= 2;
  }
  for (; e < 70;) {
    e *= 2;
  }
  return {
    ...r,
    bpm: Math.round(e * 10) / 10,
    detectedBpm: r.bpm,
  };
}

export async function musicVideoPlan({ song: r, clips: e, pace: t, onStage: i = () => {} }) {
  i("Listening to the song");
  let n = await decodeForAlign(r, SONG_MAX_SEC);
  if (!n) {
    throw new Error("Couldn't read that song file.");
  }
  let s = fingerprint(n);
  if (!s) {
    throw new Error("Couldn't read that song file.");
  }
  let a = n.length / ALIGN_RATE;
  let o = normalizeTempo(
    await Promise.race([findBeat(r, 0, 120), new Promise((h) => setTimeout(() => h(null), 45e3))]).catch(
      () => null,
    ),
  );
  let c = [];
  for (let h = 0; h < e.length; h++) {
    let m = e[h];
    let p = await decodeForAlign(m.file, 0);
    let b = p ? p.length / ALIGN_RATE : 0;
    let y = null;
    if (p && b >= MIN_CLIP_SEC) {
      let E = fingerprint(p);
      if (E) {
        y = alignClip(s, E);
      }
    }
    let S = ["locked", "shift", "free"].includes(m.klass) ? m.klass : "locked";
    let _ = !!(y && y.locked);
    let T = _ ? (S === "locked" ? "locked" : "shift") : "free";
    let x = !_ && (S === "locked" || m.singing === true);
    c.push({
      id: "c" + h,
      url: String(h),
      duration: b,
      offset: _ ? y.offset : null,
      klass: T,
      ...(x
        ? {
            risky: true,
          }
        : {}),
      activity: null,
      cuts: [],
      match: y
        ? {
            r: y.r,
            drift: y.drift,
            reason: y.reason,
            loopPeriod: y.loopPeriod,
          }
        : {
            reason: "no-audio",
          },
      visionKlass: S,
    });
    i("Matching your footage to the song (" + (h + 1) + "/" + e.length + ")");
  }
  let u = c.filter((h) => h.duration > 0);
  if (!u.length) {
    throw new Error("None of those clips had any readable audio or video.");
  }
  i("Planning the cut");
  let l = planMusicVideo({
    beat: o,
    songDuration: a,
    clips: u,
    pace: PACE_BARS[t] ? t : "normal",
    fps: MV_FPS,
  });
  let d = new Map(u.map((h) => [h.id, Number(h.url)]));
  return {
    segments: l.edl
      .map((h) => ({
        clip: d.get(h.clipId),
        s: h.in,
        e: h.out,
      }))
      .filter((h) => Number.isFinite(h.clip) && h.e > h.s),
    warnings: l.warnings || [],
    stats: l.stats || {},
    beat: o,
    songDuration: a,
  };
}
