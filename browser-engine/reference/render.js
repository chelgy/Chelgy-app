import { ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, EncodedPacketSink, Input, Mp4OutputFormat, Output, VideoSampleSink, VideoSampleSource, getFirstEncodableAudioCodec, getFirstEncodableVideoCodec } from "mediabunny";
import { FramePipeline } from "./gpu/pipeline.js";
import { CaptionRenderer } from "./captions.js";
import { loadGrade } from "./luts.js";
import { mixSoundtrack } from "./audio/mix.js";
import { mp3StartOffset, encoderPriming } from "./audio/priming.js";
import { EffectsRenderer } from "./gpu/effects.js";
import { hasEffects, effectsAt } from "./effects-plan.js";
import { benchmarkEncoder } from "./encoder-bench.js";
import { benchmarkFramePaths, FrameSubmitter } from "./frame-path.js";
import { stillZoom, layoutTitle } from "./stills.js";

var FONT_FILES = [
  "Amore.ttf",
  "Anton-Regular.ttf",
  "BarlowCondensed-Regular.ttf",
  "BarlowCondensed-SemiBold.ttf",
  "CAVELINE.ttf",
  "CormorantGaramond.ttf",
  "Inter.ttf",
  "LacunaRegular.ttf",
  "Lora.ttf",
  "Monoton-Regular.ttf",
  "PlayfairDisplay.ttf",
  "SpaceGrotesk.ttf",
];

function sourceTimeAt(r, e, t, i) {
  let n = (r + 0.5) / e;
  if (!i) {
    return n;
  }
  let s = (l) => Math.max(0.1, Math.min(4, Number(l) || 1));
  if (i.speed) {
    return n * s(i.speed);
  }
  let a = s(i.from);
  let o = s(i.to);
  let c = Math.max(0.05, t / e);
  let u = (o - a) / c;
  return a * n + 0.5 * u * n * n;
}

var timeoutAfter = (r) => new Promise((e) => setTimeout(() => e("timeout"), r));

var withTimeout = (r, e) => Promise.race([r, timeoutAfter(e)]);

async function findStartSlot(source, startTime, fps, speed) {
  try {
    let sink = source.pSink || (source.pSink = new EncodedPacketSink(source.v));
    let packet = await sink.getPacket(startTime + 1e-6, {
      metadataOnly: true,
    });
    let wait = 0;
    if (packet && Math.abs(packet.timestamp - startTime) > 1e-6) {
      let duration = Math.max(packet.duration || 0, 0.004166666666666667);
      let next = await sink.getPacket(packet.timestamp + duration + 1e-6, {
        metadataOnly: true,
      });
      if (!next || next.timestamp <= packet.timestamp) {
        return 0;
      }
      wait = next.timestamp - startTime;
    }
    if (speed) {
      let clampSpeed = (v) => Math.max(0.1, Math.min(4, Number(v) || 1));
      if (speed.speed) {
        wait = wait / clampSpeed(speed.speed);
      } else {
        let from = clampSpeed(speed.from);
        let to = clampSpeed(speed.to);
        if (Math.abs(to - from) < 0.001) {
          wait = wait / from;
        } else {
          let accel = (to - from) / Math.max(0.05, speed.__outDur);
          wait = (-from + Math.sqrt(from * from + 2 * accel * wait)) / accel;
        }
      }
    }
    return Math.max(0, Math.round(wait * fps + 1e-9));
  } catch {
    return 0;
  }
}

async function* framesAt(source, times, stats) {
  let endTime = times[times.length - 1] + 1;
  let iterator = null;
  let current = null;
  let next = null;
  let ended = false;
  let open = (from) => {
    iterator = source.vSink.samples(Math.max(0, from), endTime)[Symbol.asyncIterator]();
    ended = false;
  };
  let pull = async () => {
    if (ended) {
      return null;
    }
    let began = performance.now();
    let result = await withTimeout(iterator.next(), 8e3);
    stats.decodeMs += performance.now() - began;
    return result === "timeout" ? "stall" : result.done ? ((ended = true), null) : result.value;
  };
  open(times[0]);
  next = await pull();
  for (let i = 0; i < times.length; i++) {
    let time = times[i];
    let retries = 0;
    for (; next === "stall" && retries++ < 3;) {
      stats.stalls++;
      try {
        iterator.return();
      } catch {}
      source.vSink = new VideoSampleSink(source.v);
      open(time);
      next = await pull();
    }
    for (
      next === "stall" && (next = null);
      next &&
      next.timestamp <= time &&
      (current && current.close(), (current = next), (next = await pull()), next !== "stall");
    ) {}
    if (!current && next && next !== "stall") {
      current = next;
      next = await pull();
    }
    if (!current) {
      stats.nulls++;
      yield null;
      continue;
    }
    if (ended && !next && time - current.timestamp > 0.25) {
      stats.pastEnd = true;
    }
    yield current.clone();
  }
  if (current) {
    current.close();
  }
  if (next && next !== "stall") {
    next.close();
  }
  try {
    iterator.return();
  } catch {}
}

async function describeSource(r, e) {
  try {
    let t = await r.computePacketStats(120);
    return {
      codec: await r.getCodecParameterString(),
      width: r.displayWidth,
      height: r.displayHeight,
      rotation: r.rotation,
      fps: +(t.averagePacketRate || 0).toFixed(2),
      hdr: await r.hasHighDynamicRange(),
      colorSpace: await r.getColorSpace(),
      sizeMB: e && e.size ? +(e.size / 1048576).toFixed(1) : null,
    };
  } catch (t) {
    return {
      error: String((t && t.message) || t),
    };
  }
}

export async function renderPlan({
  plan: plan,
  getBlob: getBlob,
  assetBase: assetBase,
  wasmUrl: wasmUrl,
  onProgress = () => {},
  debugFrames = [],
  audioOnly = false,
  encoderOptions = null,
  forceFramePath = null,
  benchEncoder = false,
}) {
  let { edl: edl, specs: specs } = plan;
  let fps = Number(plan.fps) || 30;
  let W = plan.size.w;
  let H = plan.size.h;
  let began = performance.now();
  let stats = {
    chunks: [],
    sources: [],
  };
  let videoCodec = await getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "av1"], {
    width: W,
    height: H,
  });
  let audioCodec = await getFirstEncodableAudioCodec(["aac", "opus"], {
    numberOfChannels: 2,
    sampleRate: 48e3,
  });
  if (!videoCodec) {
    throw new Error("This device can't encode video.");
  }
  if (!audioCodec) {
    throw new Error("This device can't encode audio.");
  }
  let fonts = await Promise.all(
    FONT_FILES.map(async (file) => {
      let res = await fetch(assetBase + "fonts/" + file);
      return res.ok ? res.arrayBuffer() : null;
    }),
  );
  let captions = await CaptionRenderer.create({
    width: W,
    height: H,
    fonts: fonts.filter(Boolean),
    wasmUrl: wasmUrl,
  });
  let readLut = async (file) => {
    let res = await fetch(assetBase + "luts/" + file);
    return res.ok ? res.text() : null;
  };
  let output = new Output({
    format: new Mp4OutputFormat({
      fastStart: "in-memory",
    }),
    target: new BufferTarget(),
  });
  let bitrate = Math.round(W * H * fps * 0.15);
  let encOpts = encoderOptions;
  if (!encOpts && !audioOnly && benchEncoder) {
    onProgress({
      stage: "bench",
      done: 0,
      total: 1,
    });
    let bench = await benchmarkEncoder({
      codec: videoCodec,
      width: W,
      height: H,
      fps: fps,
      bitrate: bitrate,
    });
    stats.encoderBench = bench.results;
    stats.encoderChosen = bench.bestName;
    encOpts = bench.best;
  }
  let videoSource = new VideoSampleSource({
    codec: videoCodec,
    bitrate: bitrate,
    keyFrameInterval: 2,
    ...(encOpts || {}),
  });
  let audioSource = new AudioSampleSource({
    codec: audioCodec,
    bitrate: 192e3,
  });
  output.addVideoTrack(videoSource, {
    frameRate: fps,
  });
  output.addAudioTrack(audioSource);
  await output.start();
  let sources = new Map();
  async function openSource(url) {
    if (!sources.has(url)) {
      sources.set(
        url,
        (async () => {
          let blob = await getBlob(url);
          let input = new Input({
            source: new BlobSource(blob),
            formats: ALL_FORMATS,
          });
          let videoTrack = await input.getPrimaryVideoTrack();
          let audioTrack = await input.getPrimaryAudioTrack();
          if (videoTrack) {
            stats.sources.push({
              url: url,
              ...(await describeSource(videoTrack, blob)),
            });
          }
          return {
            input: input,
            v: videoTrack,
            a: audioTrack,
            blob: blob,
            vStart: videoTrack ? await videoTrack.getFirstTimestamp() : 0,
            aStart: audioTrack ? await audioTrack.getFirstTimestamp() : 0,
            vSink: videoTrack ? new VideoSampleSink(videoTrack) : null,
          };
        })(),
      );
    }
    return sources.get(url);
  }
  let canvas = new OffscreenCanvas(W, H);
  let pipe = new FramePipeline(canvas);
  let effects = null;
  let overlayCache = new Map();
  let loadOverlay = (file) => {
    let name = file.replace(/[^a-zA-Z0-9._-]/g, "");
    if (!overlayCache.has(name)) {
      overlayCache.set(
        name,
        (async () => {
          try {
            let res = await fetch(assetBase + "overlays/" + name);
            if (!res.ok) {
              return [];
            }
            let track = await new Input({
              source: new BlobSource(await res.blob()),
              formats: ALL_FORMATS,
            }).getPrimaryVideoTrack();
            if (!track) {
              return [];
            }
            let frames = [];
            for await (let sample of new VideoSampleSink(track).samples()) {
              let scaled = new OffscreenCanvas(W, H);
              let ctx = scaled.getContext("2d");
              let w = sample.displayWidth;
              let h = sample.displayHeight;
              let zoom = Math.max(W / w, H / h);
              ctx.imageSmoothingQuality = "high";
              let frame = sample.toVideoFrame();
              ctx.drawImage(frame, (W - w * zoom) / 2, (H - h * zoom) / 2, w * zoom, h * zoom);
              frame.close();
              sample.close();
              frames.push(scaled.transferToImageBitmap());
            }
            return frames;
          } catch {
            return [];
          }
        })(),
      );
    }
    return overlayCache.get(name);
  };
  let framePath = null;
  let submitter = null;
  let debug = [];
  let frameNo = 0;
  let totalFrames = specs.reduce((total, chunk) => total + chunk.spec.frames, 0);
  let stillCanvas = new OffscreenCanvas(W, H);
  let stillCtx = stillCanvas.getContext("2d");
  let titleFonts = new Map();
  let loadTitleFont = (file) => {
    let name = String(file || "Monoton-Regular.ttf").replace(/[^a-zA-Z0-9._-]/g, "");
    if (!titleFonts.has(name)) {
      titleFonts.set(
        name,
        (async () => {
          try {
            let res = await fetch(assetBase + "fonts/" + name);
            if (!res.ok) {
              return null;
            }
            let family = "ChelgyTitle" + titleFonts.size;
            let face = new FontFace(family, await res.arrayBuffer());
            await face.load();
            self.fonts.add(face);
            return family;
          } catch {
            return null;
          }
        })(),
      );
    }
    return titleFonts.get(name);
  };
  let drawStill = (picture, move, frame, frames, title) => {
    let pw = picture.width;
    let ph = picture.height;
    let zoom = Math.max(W / pw, H / ph) * stillZoom(move, frame, frames);
    let dw = pw * zoom;
    let dh = ph * zoom;
    stillCtx.imageSmoothingEnabled = true;
    stillCtx.imageSmoothingQuality = "high";
    stillCtx.fillStyle = "#000";
    stillCtx.fillRect(0, 0, W, H);
    stillCtx.drawImage(picture, (W - dw) / 2, (H - dh) / 2, dw, dh);
    let t = frame / fps;
    if (title && t >= title.from && t < title.to) {
      stillCtx.font = title.size + "px " + title.family;
      stillCtx.textAlign = "center";
      stillCtx.textBaseline = "top";
      let shadow = Math.max(2, Math.round((3 * W) / 720));
      title.lines.forEach((line, row) => {
        let y = title.top + row * title.lineH;
        stillCtx.fillStyle = "rgba(0,0,0,0.55)";
        stillCtx.fillText(line, W / 2 + shadow, y + shadow);
        stillCtx.fillStyle = "#fff";
        stillCtx.fillText(line, W / 2, y);
      });
    }
  };
  let renderStill = async (idx, spec) => {
    let chunkBegan = performance.now();
    let picture = null;
    for (let attempt = 0; attempt < 3 && !picture; attempt++) {
      try {
        picture = await createImageBitmap(await getBlob(spec.url));
      } catch {
        picture = null;
      }
    }
    if (!picture) {
      throw new Error("Couldn't load picture " + (idx + 1));
    }
    pipe.setLut(null);
    pipe.setBroll(null);
    captions.setTrack(spec.ass || null);
    let title = null;
    if (spec.title && spec.title.text) {
      let family = await loadTitleFont(spec.title.font);
      if (family) {
        let text = String(spec.title.text);
        stillCtx.font = "100px " + family;
        let measured = stillCtx.measureText(text).width;
        let em = measured > 0 && text.length ? measured / (text.length * 100) : 0;
        let { lines: lines, size: size } = layoutTitle(text, W, em);
        let lineH = Math.round(size * 1.18);
        title = {
          family: family,
          lines: lines,
          size: size,
          lineH: lineH,
          top: Math.round((H - lines.length * lineH) / 2),
          from: Math.max(0, Number(spec.title.from) || 0),
          to: Number(spec.title.to) || 0,
        };
      }
    }
    if (!framePath) {
      framePath = "canvas";
      try {
        drawStill(picture, spec.move, 0, spec.frames, title);
        let bench = await benchmarkFramePaths({
          pipe: pipe,
          canvas: canvas,
          frame: {
            toVideoFrame: () =>
              new VideoFrame(stillCanvas, {
                timestamp: 0,
              }),
          },
          rotate: 0,
          codec: videoCodec,
          bitrate: bitrate,
          encOpts: encOpts,
          fps: fps,
          W: W,
          H: H,
          paths: forceFramePath ? [forceFramePath] : void 0,
        });
        stats.pipelineBench = bench.results;
        framePath = bench.path;
        pipe.nv12Full = bench.fullRange;
        stats.nv12FullRange = bench.fullRange;
      } catch (err) {
        stats.pipelineBench = [
          {
            error: String((err && err.message) || err).slice(0, 120),
          },
        ];
      }
      stats.framePath = framePath;
      submitter = new FrameSubmitter(framePath, pipe, canvas, fps, W, H);
    }
    for (let i = 0; i < spec.frames; i++) {
      drawStill(picture, spec.move, i, spec.frames, title);
      let caption = captions.render(i / fps);
      if (caption.changed) {
        pipe.setCaptions(caption.rgba);
      }
      pipe.draw(stillCanvas, 0);
      if (debugFrames.includes(frameNo)) {
        debug.push({
          frame: frameNo,
          rgba: pipe.read(),
        });
      }
      await submitter.push(videoSource, frameNo / fps, frameNo % (fps * 2) === 0);
      frameNo++;
      if (frameNo % 10 === 0) {
        onProgress({
          stage: "video",
          done: frameNo,
          total: totalFrames,
        });
      }
    }
    picture.close();
    stats.chunks.push({
      idx: idx,
      frames: spec.frames,
      ms: Math.round(performance.now() - chunkBegan),
      nulls: 0,
      still: true,
    });
  };
  for (let { idx: idx, spec: spec } of audioOnly ? [] : [...specs].sort((a, b) => a.idx - b.idx)) {
    if (spec.kind === "still") {
      await renderStill(idx, spec);
      continue;
    }
    let chunkBegan = performance.now();
    let source = await openSource(spec.sourceUrl);
    pipe.setLut(await loadGrade(spec.footage || "none", spec.look || "none", readLut));
    captions.setTrack(spec.ass || null);
    let stills = [];
    for (let cue of spec.broll || []) {
      try {
        let img = await createImageBitmap(await getBlob(cue.url), {
          colorSpaceConversion: "none",
          premultiplyAlpha: "none",
        });
        stills.push({
          at: Number(Number(cue.at).toFixed(3)),
          end: Number(Number(cue.end).toFixed(3)),
          img: img,
        });
      } catch {}
    }
    let startTime = source.vStart + (Number(spec.startSec) || 0) + (Number(spec.trimStart) || 0);
    let startSlot = await findStartSlot(
      source,
      startTime,
      fps,
      spec.speed
        ? {
            ...spec.speed,
            __outDur: spec.frames / fps,
          }
        : null,
    );
    let times = [];
    for (let i = 0; i < spec.frames; i++) {
      times.push(startTime + sourceTimeAt(Math.max(i, startSlot), fps, spec.frames, spec.speed) - 1e-6);
    }
    let withFx = hasEffects(spec);
    stats.startSlots = stats.startSlots || [];
    stats.startSlots.push(startSlot);
    let dubFrames = null;
    let burnFrames = null;
    if (withFx) {
      effects = effects || new EffectsRenderer(pipe);
      effects.resetChunk();
      let fx = spec.fx;
      if (fx.dub && fx.dub.url) {
        try {
          let dubSource = await openSource(fx.dub.url);
          let dubReader = {
            v: dubSource.v,
            vSink: new VideoSampleSink(dubSource.v),
          };
          let dubStart = dubSource.vStart + Math.max(0, Number(fx.dub.startSec) || 0);
          let dubTimes = [];
          for (let i = 0; i < spec.frames; i++) {
            dubTimes.push(dubStart + Math.max(i, startSlot) / fps - 1e-6);
          }
          dubFrames = framesAt(dubReader, dubTimes, {
            decodeMs: 0,
            nulls: 0,
            stalls: 0,
            pastEnd: false,
          })[Symbol.asyncIterator]();
        } catch {
          dubFrames = null;
        }
      }
      if (fx.burn && fx.burn.file) {
        burnFrames = await loadOverlay(String(fx.burn.file));
      }
    }
    let chunkStats = {
      decodeMs: 0,
      drawMs: 0,
      encodeMs: 0,
      nulls: 0,
      stale: 0,
      refetched: 0,
      stalls: 0,
      held: 0,
      pastEnd: false,
      sampled: 0,
      sGpuMs: 0,
      sHandoffMs: 0,
      sEncodeMs: 0,
    };
    if (!framePath) {
      framePath = "canvas";
      try {
        let first = await withTimeout(source.vSink.getSample(times[0]), 8e3);
        if (first && first !== "timeout") {
          let bench = await benchmarkFramePaths({
            pipe: pipe,
            canvas: canvas,
            frame: first,
            rotate: spec.rotate || 0,
            codec: videoCodec,
            bitrate: bitrate,
            encOpts: encOpts,
            fps: fps,
            W: W,
            H: H,
            paths: forceFramePath ? [forceFramePath] : void 0,
          });
          stats.pipelineBench = bench.results;
          framePath = bench.path;
          pipe.nv12Full = bench.fullRange;
          stats.nv12FullRange = bench.fullRange;
          first.close();
        }
      } catch (err) {
        stats.pipelineBench = [
          {
            error: String((err && err.message) || err).slice(0, 120),
          },
        ];
      }
      stats.framePath = framePath;
      submitter = new FrameSubmitter(framePath, pipe, canvas, fps, W, H);
    }
    let last = null;
    let activeStill = null;
    let i2 = 0;
    for await (let sample of framesAt(source, times, chunkStats)) {
      let current = sample;
      if (!current) {
        chunkStats.held++;
        current = last ? last.clone() : null;
      }
      if (!current) {
        throw new Error("No video at " + times[i2].toFixed(2) + "s in chunk " + idx);
      }
      let t0 = performance.now();
      let slot = Math.max(i2, startSlot);
      let t = slot / fps;
      let still = stills.find((s) => t >= s.at && t <= s.end) || null;
      if (still !== activeStill) {
        pipe.setBroll(still ? still.img : null);
        activeStill = still;
      }
      let caption = captions.render(t);
      if (caption.changed) {
        pipe.setCaptions(caption.rgba);
      }
      let repeat = i2 > 0 && slot === Math.max(i2 - 1, startSlot);
      let dubSample = null;
      if (dubFrames) {
        let nextDub = await dubFrames.next();
        dubSample = nextDub.done ? null : nextDub.value;
      }
      let videoFrame = repeat ? null : current.toVideoFrame();
      if (!repeat) {
        if (withFx) {
          let fxNow = effectsAt(spec, slot, fps, W, H);
          let dubFrame = dubSample && fxNow.dub ? dubSample.toVideoFrame() : null;
          let burnFrame =
            fxNow.burn && burnFrames && burnFrames.length
              ? burnFrames[Math.min(fxNow.burn.frame, burnFrames.length - 1)]
              : null;
          effects.draw(videoFrame, spec.rotate || 0, fxNow, dubFrame, burnFrame);
          if (dubFrame) {
            dubFrame.close();
          }
        } else {
          pipe.draw(videoFrame, spec.rotate || 0);
        }
      }
      if (videoFrame) {
        videoFrame.close();
      }
      if (dubSample) {
        dubSample.close();
      }
      if (debugFrames.includes(frameNo)) {
        debug.push({
          frame: frameNo,
          rgba: pipe.read(),
        });
      }
      let sampled = frameNo % 10 === 5;
      if (sampled) {
        pipe.gl.finish();
      }
      let t1 = performance.now();
      chunkStats.drawMs += t1 - t0;
      let times2 = await submitter.push(videoSource, frameNo / fps, frameNo % (fps * 2) === 0);
      let t2 = performance.now();
      chunkStats.encodeMs += t2 - t1;
      if (sampled) {
        chunkStats.sampled++;
        chunkStats.sGpuMs += t1 - t0;
        chunkStats.sHandoffMs += times2.handoffMs;
        chunkStats.sEncodeMs += times2.encodeMs;
      }
      if (last && last !== current) {
        last.close();
      }
      last = current;
      i2++;
      frameNo++;
      if (frameNo % 10 === 0) {
        onProgress({
          stage: "video",
          done: frameNo,
          total: totalFrames,
        });
      }
    }
    if (last) {
      last.close();
    }
    if (dubFrames) {
      try {
        await dubFrames.return();
      } catch {}
    }
    for (let key of ["decodeMs", "drawMs", "encodeMs"]) {
      chunkStats[key] = Math.round(chunkStats[key]);
    }
    if (chunkStats.sampled) {
      chunkStats.perFrame = {
        gpuMs: +(chunkStats.sGpuMs / chunkStats.sampled).toFixed(1),
        handoffMs: +(chunkStats.sHandoffMs / chunkStats.sampled).toFixed(1),
        encodeMs: +(chunkStats.sEncodeMs / chunkStats.sampled).toFixed(1),
      };
    }
    delete chunkStats.sGpuMs;
    delete chunkStats.sHandoffMs;
    delete chunkStats.sEncodeMs;
    delete chunkStats.sampled;
    stats.chunks.push({
      idx: idx,
      frames: spec.frames,
      ms: Math.round(performance.now() - chunkBegan),
      ...chunkStats,
    });
  }
  if (submitter) {
    await submitter.flush(videoSource);
  }
  videoSource.close();
  let audioBegan = performance.now();
  let faceless = String(edl.style || "") === "faceless";
  let pieces = faceless
    ? edl.voice
      ? [
          {
            kind: "bridge",
            url: edl.voice,
            trim: 0,
            dur: totalFrames / fps,
          },
        ]
      : []
    : [...specs]
        .sort((a, b) => a.idx - b.idx)
        .map(({ spec: spec }) =>
          spec.kind === "bridge"
            ? {
                kind: "bridge",
                url: spec.sourceUrl,
                trim: Number(spec.trimStart) || 0,
                dur: spec.frames / fps,
              }
            : {
                kind: "segment",
                clip: spec.clip,
                s: Number(spec.startSec) || 0,
                dur: spec.frames / fps,
              },
        );
  let readAudio = async (url, from, seconds) => {
    let source =
      url && sources.has(url)
        ? await openSource(url)
        : await (async () => {
            let blob = await getBlob(url);
            let track = await new Input({
              source: new BlobSource(blob),
              formats: ALL_FORMATS,
            }).getPrimaryAudioTrack();
            return {
              a: track,
              blob: blob,
              aStart: track ? await track.getFirstTimestamp() : 0,
            };
          })();
    if (!source.a) {
      return null;
    }
    let sink = new AudioSampleSink(source.a);
    let mp3Offset = await mp3StartOffset(source.a, source.blob);
    let start = (source.v ? source.vStart : Math.max(0, source.aStart)) + mp3Offset + from;
    let end = seconds == null ? 1 / 0 : start + seconds;
    let rate = 0;
    let channels = 0;
    let parts = [];
    for await (let sample of sink.samples(start, end)) {
      rate = sample.sampleRate;
      channels = sample.numberOfChannels;
      let planes = [];
      for (let ch = 0; ch < channels; ch++) {
        let plane = new Float32Array(sample.numberOfFrames);
        sample.copyTo(plane, {
          planeIndex: ch,
          format: "f32-planar",
        });
        planes.push(plane);
      }
      parts.push({
        ts: sample.timestamp,
        ch: planes,
      });
      sample.close();
    }
    if (!parts.length) {
      return null;
    }
    let length =
      seconds == null
        ? Math.round((parts.at(-1).ts - start) * rate + parts.at(-1).ch[0].length)
        : Math.round(seconds * rate);
    let out = Array.from(
      {
        length: channels,
      },
      () => new Float32Array(Math.max(0, length)),
    );
    for (let part of parts) {
      let offset = Math.round((part.ts - start) * rate);
      for (let ch = 0; ch < channels; ch++) {
        let plane = part.ch[ch];
        for (let k = 0; k < plane.length; k++) {
          let at = offset + k;
          if (at >= 0 && at < length) {
            out[ch][at] = plane[k];
          }
        }
      }
    }
    return {
      rate: rate,
      channels: out,
    };
  };
  let track2 = await mixSoundtrack({
    pieces: pieces,
    sources: edl.sources || [],
    gains: edl.gains || {},
    music: edl.music || null,
    musicDb: Number.isFinite(Number(edl.musicDb)) ? Number(edl.musicDb) : -20,
    totalSeconds: faceless ? totalFrames / fps : null,
    muteFootage: ["fashion", "realestate", "musicvideo", "musicvideofx"].includes(String(edl.style || "")),
    readAudio: readAudio,
    onProgress: (done) =>
      onProgress({
        stage: "audio",
        done: done,
        total: 1,
      }),
  });
  if (audioOnly) {
    return {
      track: track2,
    };
  }
  let priming = await encoderPriming(audioCodec, 48e3);
  stats.audioPrimingSamples = priming;
  let totalSamples = track2[0].length;
  let STEP = 48e3;
  for (let at = 0; at < totalSamples; at += STEP) {
    let n = Math.min(STEP, totalSamples - at);
    let data = new Float32Array(n * 2);
    data.set(track2[0].subarray(at, at + n), 0);
    data.set(track2[1].subarray(at, at + n), n);
    let sample = new AudioSample({
      data: data,
      format: "f32-planar",
      numberOfChannels: 2,
      sampleRate: 48e3,
      timestamp: (at - priming) / 48e3,
    });
    await audioSource.add(sample);
    sample.close();
  }
  audioSource.close();
  await output.finalize();
  let finished = performance.now();
  for (let source of sources.values()) {
    try {
      (await source).input.dispose?.();
    } catch {}
  }
  return {
    bytes: output.target.buffer,
    videoCodec: videoCodec,
    audioCodec: audioCodec,
    frames: frameNo,
    stats: {
      ...stats,
      videoMs: Math.round(audioBegan - began),
      audioAndMuxMs: Math.round(finished - audioBegan),
      totalMs: Math.round(finished - began),
      duration: frameNo / fps,
    },
    debug: debug,
  };
}
