import { BufferTarget, CanvasSource, Mp4OutputFormat, Output } from "mediabunny";

var ENCODER_VARIANTS = [
  {
    name: "quality",
    latencyMode: "quality",
  },
  {
    name: "realtime",
    latencyMode: "realtime",
  },
  {
    name: "realtime+hw",
    latencyMode: "realtime",
    hardwareAcceleration: "prefer-hardware",
  },
  {
    name: "quality+hw",
    latencyMode: "quality",
    hardwareAcceleration: "prefer-hardware",
  },
];

export async function benchmarkEncoder({ codec: r, width: e, height: t, fps: i, bitrate: n, frames: s = 60 }) {
  let a = new OffscreenCanvas(e, t);
  let o = a.getContext("2d");
  let c = [];
  for (let l of ENCODER_VARIANTS) {
    try {
      let d = new Output({
        format: new Mp4OutputFormat(),
        target: new BufferTarget(),
      });
      let { name: f, ...h } = l;
      let m = new CanvasSource(a, {
        codec: r,
        bitrate: n,
        keyFrameInterval: 2,
        ...h,
      });
      d.addVideoTrack(m, {
        frameRate: i,
      });
      await d.start();
      let p = performance.now();
      for (let b = 0; b < s; b++) {
        let y = o.createLinearGradient(0, (b * 7) % t, e, t);
        y.addColorStop(0, `hsl(${(b * 5) % 360},60%,45%)`);
        y.addColorStop(1, `hsl(${(b * 5 + 150) % 360},50%,25%)`);
        o.fillStyle = y;
        o.fillRect(0, 0, e, t);
        o.fillStyle = "#fff";
        o.fillRect((b * 23) % e, (b * 41) % t, 220, 220);
        await m.add(b / i, 1 / i);
      }
      m.close();
      await d.finalize();
      c.push({
        name: f,
        fps: Math.round(s / ((performance.now() - p) / 1e3)),
        opts: h,
      });
    } catch (d) {
      c.push({
        name: l.name,
        fps: 0,
        error: String((d && d.message) || d).slice(0, 120),
      });
    }
  }
  let u = c.filter((l) => l.fps > 0).sort((l, d) => d.fps - l.fps)[0] || null;
  return {
    results: c.map(({ opts: l, ...d }) => d),
    best: u ? u.opts : {},
    bestName: u ? u.name : null,
  };
}
