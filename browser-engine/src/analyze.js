import { ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, Input, Mp4OutputFormat, Output, VideoSampleSink, canEncodeAudio } from "mediabunny";
import { encoderPriming, mp3StartOffset } from "./audio/priming.js";

var SAMPLE_FPS = 2;

var THUMB_W = 128;

var THUMB_H = 72;

var DIFF_THRESHOLD = 4080 / 219;

function activityFromDiffs(r, e) {
  let t = Math.max(1, Math.ceil(Number(e) || 0));
  let i = new Array(t).fill(0);
  let n = new Array(t).fill(0);
  let s = (l) => Math.max(0, Math.min(1, l / 255));
  let a = 0.55;
  let o = [];
  for (let l of r) {
    let d = Math.min(t - 1, Math.max(0, Math.floor(l.t)));
    let f = s(l.v);
    if (f >= a) {
      o.push(Math.round(l.t * 10) / 10);
      continue;
    }
    i[d] += f;
    n[d] += 1;
  }
  let c = 0.06;
  return {
    activity: i.map((l, d) => {
      if (!n[d]) {
        return 0;
      }
      let f = l / n[d];
      return f < 0.0025 ? 0 : Math.max(2, Math.min(9, Math.round(9 * Math.sqrt(f / c))));
    }),
    cuts: o.slice(0, 200),
  };
}

async function extractSpeechAudio(r, e, t, i) {
  let n = new AudioSampleSink(r.a);
  let s = 0;
  let a = null;
  let o = null;
  let c = 0;
  let u = 0;
  let l = [];
  let d = async (m) => {
    l.push(m);
    let p = l.reduce((b, y) => b + y.length, 0);
    for (; p >= s;) {
      let b = new Float32Array(s);
      let y = 0;
      for (; y < s;) {
        let _ = l[0];
        let T = Math.min(_.length, s - y);
        b.set(_.subarray(0, T), y);
        y += T;
        if (T === _.length) {
          l.shift();
        } else {
          l[0] = _.subarray(T);
        }
      }
      let S = new AudioSample({
        data: b,
        format: "f32-planar",
        numberOfChannels: 1,
        sampleRate: s,
        timestamp: (c - u) / s,
      });
      await o.add(S);
      S.close();
      c += s;
      p -= s;
    }
  };
  let f = 0;
  for await (let m of n.samples(e)) {
    if (!a) {
      s = m.sampleRate;
      let x = (await canEncodeAudio("aac", {
        numberOfChannels: 1,
        sampleRate: s,
        bitrate: 48e3,
      }))
        ? "aac"
        : (await canEncodeAudio("opus", {
              numberOfChannels: 1,
              sampleRate: 48e3,
              bitrate: 48e3,
            })) && s === 48e3
          ? "opus"
          : null;
      if (!x) {
        throw (m.close(), new Error("this device can't encode audio at " + s + "Hz"));
      }
      u = await encoderPriming(x, s);
      a = new Output({
        format: new Mp4OutputFormat(),
        target: new BufferTarget(),
      });
      o = new AudioSampleSource({
        codec: x,
        bitrate: 48e3,
      });
      a.addAudioTrack(o);
      await a.start();
      a.codec = x;
    }
    let p = m.numberOfFrames;
    let b = m.numberOfChannels;
    let y = new Float32Array(p);
    let S = new Float32Array(p);
    for (let x = 0; x < b; x++) {
      m.copyTo(S, {
        planeIndex: x,
        format: "f32-planar",
      });
      for (let E = 0; E < p; E++) {
        y[E] += S[E] / b;
      }
    }
    let _ = Math.round((m.timestamp - e) * s);
    m.close();
    if (_ > f) {
      await d(new Float32Array(_ - f));
      f = _;
    }
    let T = Math.max(0, f - _);
    if (T < p) {
      await d(y.subarray(T));
      f += p - T;
    }
    if (t && i) {
      i(Math.min(1, f / s / t));
    }
  }
  if (!a) {
    return null;
  }
  let h = l.reduce((m, p) => m + p.length, 0);
  if (h) {
    await d(new Float32Array(s - h));
  }
  o.close();
  await a.finalize();
  return {
    bytes: a.target.buffer,
    codec: a.codec,
    seconds: f / s,
  };
}

async function measureActivity(r, e, t, i) {
  let n = new VideoSampleSink(r.v);
  let a = new OffscreenCanvas(THUMB_W, THUMB_H).getContext("2d", {
    willReadFrequently: true,
  });
  let o = null;
  let c = null;
  let u = 0;
  let l = [];
  let d = (f, h) => {
    a.drawImage(f.toCanvasImageSource(), 0, 0, THUMB_W, THUMB_H);
    let m = a.getImageData(0, 0, THUMB_W, THUMB_H).data;
    let p = new Float32Array(THUMB_W * THUMB_H);
    for (let b = 0, y = 0; b < p.length; b++, y += 4) {
      p[b] = 0.2126 * m[y] + 0.7152 * m[y + 1] + 0.0722 * m[y + 2];
    }
    if (o) {
      let b = 0;
      for (let y = 0; y < p.length; y++) {
        if (Math.abs(p[y] - o[y]) > DIFF_THRESHOLD) {
          b++;
        }
      }
      l.push({
        t: h,
        v: (255 * b) / p.length,
      });
    }
    o = p;
  };
  for await (let f of n.samples(e)) {
    let h = f.timestamp - e;
    for (; c && h >= (u + 0.5) / SAMPLE_FPS;) {
      d(c.sample, u / SAMPLE_FPS);
      u++;
    }
    if (c) {
      c.sample.close();
    }
    c = {
      sample: f,
    };
    if (t && i && u % 4 === 0) {
      i(Math.min(1, h / t));
    }
  }
  if (c) {
    d(c.sample, u / SAMPLE_FPS);
    c.sample.close();
  }
  return l.length ? activityFromDiffs(l, t || u / SAMPLE_FPS) : null;
}

export async function analyzeClip({
  file: r,
  wantAudio: e = true,
  wantActivity: t = false,
  onProgress: i = () => {},
}) {
  let n = new Input({
    source: new BlobSource(r),
    formats: ALL_FORMATS,
  });
  try {
    let s = await n.getPrimaryVideoTrack();
    let a = await n.getPrimaryAudioTrack();
    let o = s ? await s.getFirstTimestamp() : 0;
    let c = a ? await a.getFirstTimestamp() : 0;
    let u = s ? o : Math.max(0, c);
    let l = Math.max(0, (await n.computeDuration()) - u);
    let d = 0;
    let f = 0;
    let h = () => i(t && s ? (d + f) / 2 : d);
    let [m, p] = await Promise.all([
      e && a
        ? extractSpeechAudio(
            {
              a,
            },
            u + (await mp3StartOffset(a, r)),
            l,
            (b) => {
              d = b;
              h();
            },
          )
        : null,
      t && s
        ? measureActivity(
            {
              v: s,
            },
            u,
            l,
            (b) => {
              f = b;
              h();
            },
          ).catch(() => null)
        : null,
    ]);
    return {
      audio: m ? m.bytes : null,
      audioCodec: m ? m.codec : null,
      activity: p,
      duration: l,
    };
  } finally {
    try {
      n.dispose?.();
    } catch {}
  }
}
