import { checkSupport } from "./support.js";
import { renderPlan } from "./render.js";
import { analyzeClip } from "./analyze.js";
import { findBeat } from "./beat.js";
import { musicVideoPlan } from "./musicvideo.js";

self.onmessage = async (r) => {
  if (r.data && r.data.beat) {
    try {
      let { url: d, hint: f, seconds: h = 60 } = r.data.beat;
      let m = await fetch(d);
      if (!m.ok) {
        throw new Error("couldn't load the score");
      }
      self.postMessage({
        type: "beat",
        beat: await findBeat(await m.blob(), f, h),
      });
    } catch (d) {
      self.postMessage({
        type: "error",
        error: String((d && d.message) || d),
      });
    }
    return;
  }
  if (r.data && r.data.musicvideo) {
    try {
      let d = await musicVideoPlan({
        ...r.data.musicvideo,
        onStage: (f) =>
          self.postMessage({
            type: "stage",
            stage: f,
          }),
      });
      self.postMessage({
        type: "musicvideo",
        ...d,
      });
    } catch (d) {
      self.postMessage({
        type: "error",
        error: String((d && d.message) || d),
      });
    }
    return;
  }
  if (r.data && r.data.analyze) {
    try {
      let d = await analyzeClip({
        ...r.data.analyze,
        onProgress: (f) =>
          self.postMessage({
            type: "progress",
            stage: "analyze",
            done: f,
            total: 1,
          }),
      });
      self.postMessage(
        {
          type: "analyzed",
          ...d,
        },
        d.audio ? [d.audio] : [],
      );
    } catch (d) {
      self.postMessage({
        type: "error",
        error: String((d && d.stack) || d),
      });
    }
    return;
  }
  let {
    plan: e,
    files: t = {},
    assetBase: i,
    wasmUrl: n,
    debugFrames: s = [],
    audioOnly: a = false,
    forceFramePath: o = null,
    benchEncoder: c = false,
    strict: u = false,
  } = r.data;
  let l = async (d) => {
    if (t[d]) {
      return t[d];
    }
    let f = await fetch(d);
    if (!f.ok) {
      throw new Error("couldn't load " + d);
    }
    return f.blob();
  };
  try {
    if (u) {
      let f = checkSupport(e.edl || {}, e.specs || []);
      if (!f.ok) {
        throw new Error("not supported on this device yet: " + f.why);
      }
    }
    let d = await renderPlan({
      plan: e,
      getBlob: l,
      assetBase: i,
      wasmUrl: n,
      debugFrames: s,
      audioOnly: a,
      forceFramePath: o,
      benchEncoder: c,
      onProgress: (f) =>
        self.postMessage({
          type: "progress",
          ...f,
        }),
    });
    if (a) {
      self.postMessage({
        type: "audio",
        L: d.track[0],
        R: d.track[1],
      });
      return;
    }
    self.postMessage(
      {
        type: "done",
        ...d,
      },
      [d.bytes, ...d.debug.map((f) => f.rgba.buffer)],
    );
  } catch (d) {
    self.postMessage({
      type: "error",
      error: String((d && d.stack) || d),
    });
  }
};
