// The engine's front door. The page (src/localRender.js) posts one job per worker:
//   { plan, files, assetBase, wasmUrl, strict, toDisk }  render an edit
//   { analyze } { beat } { musicvideo }                  listen and look before planning
// and { visible: true | false } whenever the page is shown or hidden during a render.
import { analyzeClip } from "./analyze.js";
import { findBeat } from "./beat.js";
import { musicVideoPlan } from "./musicvideo.js";
import { renderPlan } from "./render.js";
import { checkSupport } from "./support.js";

const post = (message, transfer = []) => self.postMessage(message, transfer);
const fail = (e, full) => post({ type: "error", error: String((e && ((full && e.stack && (e.stack.includes(e.message) ? e.stack : e.message + "\n" + e.stack)) || e.message)) || e) });

let visible = true, waiting = [];
const whenVisible = () => (visible ? Promise.resolve() : new Promise((resolve) => waiting.push(resolve)));

self.onmessage = async ({ data }) => {
  if (!data) return;
  if ("visible" in data) {
    visible = !!data.visible;
    if (visible) { waiting.forEach((go) => go()); waiting = []; }
  } else if (data.beat) {
    try {
      const { url, hint, seconds = 60 } = data.beat, res = await fetch(url);
      if (!res.ok) throw new Error("couldn't load the score");
      post({ type: "beat", beat: await findBeat(await res.blob(), hint, seconds) });
    } catch (e) { fail(e); }
  } else if (data.musicvideo) {
    try { post({ type: "musicvideo", ...(await musicVideoPlan({ ...data.musicvideo, onStage: (stage) => post({ type: "stage", stage }) })) }); }
    catch (e) { fail(e); }
  } else if (data.analyze) {
    try {
      const d = await analyzeClip({ ...data.analyze, onProgress: (done) => post({ type: "progress", stage: "analyze", done, total: 1 }) });
      post({ type: "analyzed", ...d }, d.audio ? [d.audio] : []);
    } catch (e) { fail(e, true); }
  } else if (data.plan) await render(data);
};

async function render({ plan, files = {}, strict = false, testFaultAt = null, ...options }) {
  const getBlob = async (url) => {
    if (files[url]) return files[url];
    const res = await fetch(url);
    if (!res.ok) throw new Error("couldn't load " + url);
    return res.blob();
  };
  try {
    if (strict) {
      const ok = checkSupport(plan.edl || {}, plan.specs || []);
      if (!ok.ok) throw new Error("not supported on this device yet: " + ok.why);
    }
    // For tests: take the graphics context away once, at the end of one segment.
    const testFault = testFaultAt == null ? null : (session, no, attempt) => {
      if (no === testFaultAt && attempt === 1) session.pipe.gl.getExtension("WEBGL_lose_context").loseContext();
    };
    const d = await renderPlan({ ...options, plan, getBlob, whenVisible, testFault, onProgress: (p) => post({ type: "progress", ...p }) });
    if (options.audioOnly) return post({ type: "audio", L: d.track[0], R: d.track[1] });
    post({ type: "done", ...d }, [...(d.bytes ? [d.bytes] : []), ...d.debug.map((f) => f.rgba.buffer)]);
  } catch (e) { fail(e, true); }
}
