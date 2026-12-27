// Draws part of one shot of footage: decode, grade, b-roll, effects, captions, encode.
import { VideoSampleSink } from "mediabunny";
import { findStartSlot, framesAt, sourceTimeAt, withTimeout } from "./clip-reader.js";
import { effectsAt, hasEffects } from "./effects-plan.js";
import { loadGrade } from "./luts.js";

// Motion blur mixes up to six frames, so an effect shot picked up part-way first redraws
// the five before it (without encoding them) and carries on exactly as if never stopped.
const RUN_UP = 5;

// lo/hi: which of the shot's own frames to make. first: the output frame number of frame 0.
export async function drawFootage(r, session, { idx, spec, first }, lo, hi) {
  const { assets, captions, fps, W, H } = r, { pipe } = session;
  const began = performance.now(), source = await assets.source(spec.sourceUrl);
  pipe.setLut(await loadGrade(spec.footage || "none", spec.look || "none", assets.readLut));
  pipe.setBroll(null);
  captions.setTrack(spec.ass || null);

  const startTime = source.vStart + (Number(spec.startSec) || 0) + (Number(spec.trimStart) || 0);
  const startSlot = await findStartSlot(source, startTime, fps, spec.speed ? { ...spec.speed, __outDur: spec.frames / fps } : null);
  const withFx = hasEffects(spec), start = withFx ? Math.max(0, lo - RUN_UP) : lo;
  const times = [], stats = { decodeMs: 0, drawMs: 0, encodeMs: 0, nulls: 0, stalls: 0, held: 0, pastEnd: false };
  for (let i = start; i < hi; i++) times.push(startTime + sourceTimeAt(Math.max(i, startSlot), fps, spec.frames, spec.speed) - 1e-6);

  const stills = [];
  let dub = null, burn = null, last = null, active = null, i = start;
  try {
    for (const cue of spec.broll || []) {
      const at = Number(Number(cue.at).toFixed(3)), end = Number(Number(cue.end).toFixed(3));
      if (end < start / fps || at > hi / fps) continue;
      try { stills.push({ at, end, img: await createImageBitmap(await r.getBlob(cue.url), { colorSpaceConversion: "none", premultiplyAlpha: "none" }) }); } catch {}
    }
    if (withFx) {
      session.effects.resetChunk();
      const { dub: d, burn: b } = spec.fx;
      if (d && d.url) try {
        const src = await assets.source(d.url), from = src.vStart + Math.max(0, Number(d.startSec) || 0), at = [];
        for (let k = start; k < hi; k++) at.push(from + Math.max(k, startSlot) / fps - 1e-6);
        dub = framesAt({ v: src.v, vSink: new VideoSampleSink(src.v) }, at, { decodeMs: 0, nulls: 0, stalls: 0, pastEnd: false });
      } catch { dub = null; }
      if (b && b.file) burn = await assets.overlay(b.file);
    }
    await r.ready(session, async () => {
      const f = await withTimeout(source.vSink.getSample(times[0]), 8e3);
      return f && f !== "timeout" ? { frame: f, rotate: spec.rotate || 0, done: () => f.close() } : null;
    });

    for await (const sample of framesAt(source, times, stats)) {
      let current = sample;
      if (!current) { stats.held++; current = last ? last.clone() : null; }
      if (!current) throw new Error("No video at " + times[i - start].toFixed(2) + "s in chunk " + idx);
      if (last) last.close();
      last = current;
      const t0 = performance.now(), slot = Math.max(i, startSlot), t = slot / fps;
      const still = stills.find((s) => t >= s.at && t <= s.end) || null;
      if (still !== active) { pipe.setBroll(still ? still.img : null); active = still; }
      const caption = captions.render(t);
      if (caption.changed) pipe.setCaptions(caption.rgba);
      const next = dub ? await dub.next() : null, dubbed = next && !next.done ? next.value : null;
      // Same moment as the frame before: the picture is already on the canvas.
      if (!(i > start && slot === Math.max(i - 1, startSlot))) {
        const frame = current.toVideoFrame();
        let over = null;
        try {
          if (withFx) {
            const now = effectsAt(spec, slot, fps, W, H);
            over = dubbed && now.dub ? dubbed.toVideoFrame() : null;
            session.effects.draw(frame, spec.rotate || 0, now, over, now.burn && burn && burn.length ? burn[Math.min(now.burn.frame, burn.length - 1)] : null);
          } else pipe.draw(frame, spec.rotate || 0);
        } finally { frame.close(); if (over) over.close(); }
      }
      if (dubbed) dubbed.close();
      const t1 = performance.now();
      stats.drawMs += t1 - t0;
      if (i >= lo) await r.emit(session, first + i);
      stats.encodeMs += performance.now() - t1;
      i++;
    }
  } finally {
    if (last) last.close();
    if (dub) try { await dub.return(); } catch {}
    for (const s of stills) s.img.close();
  }
  for (const k of ["decodeMs", "drawMs", "encodeMs"]) stats[k] = Math.round(stats[k]);
  return { idx, frames: hi - lo, ms: Math.round(performance.now() - began), startSlot, ...stats };
}
