// Renders an edit on this device.
//
// WHY IT IS BUILT IN SEGMENTS
// The first version drew the whole video in one graphics session and kept the finished file
// and the entire soundtrack in memory. Long videos ran out of one or the other. Now:
//   - the picture is made about a minute at a time, each with a fresh graphics context and
//     encoder (segments.js, gpu-session.js);
//   - a segment that fails is made again on its own; only finished segments are written;
//   - the file is written to disk as it goes (output-file.js);
//   - the sound is mixed a second at a time, alongside the picture (audio/mix.js).
// One file is open from start to finish, so there is no joining step, and one audio encoder
// runs throughout, so there are no seams to hear.
import { AudioSample, AudioSampleSource, EncodedVideoPacketSource, Mp4OutputFormat, Output,
  getFirstEncodableAudioCodec, getFirstEncodableVideoCodec } from "mediabunny";
import { Assets } from "./assets.js";
import { SoundtrackMixer } from "./audio/mix.js";
import { encoderPriming } from "./audio/priming.js";
import { CaptionRenderer } from "./captions.js";
import { drawFootage } from "./draw-footage.js";
import { drawStillShot } from "./draw-still.js";
import { FONT_FILES } from "./fonts.js";
import { benchmarkFramePaths } from "./frame-path.js";
import { GpuSession } from "./gpu-session.js";
import { openOutputFile } from "./output-file.js";
import { planSegments, segmentLength } from "./segments.js";

const RATE = 48e3, AUDIO_BITRATE = 192e3, TRIES = 3;
const MUSIC_ONLY = ["fashion", "realestate", "musicvideo", "musicvideofx"];
// Trying again can't help with these.
const PERMANENT = /Couldn't load picture|No video at|couldn't load http|storage space|isn't available on this device/;

export async function renderPlan(options) {
  const r = new Render(options);
  try { return await r.run(); }
  finally { await r.close(); }
}

class Render {
  constructor({ plan, getBlob, assetBase, wasmUrl, onProgress = () => {}, debugFrames = [], audioOnly = false,
    encoderOptions = null, forceFramePath = null, toDisk = false, segmentSeconds = null, whenVisible = async () => {}, testFault = null }) {
    Object.assign(this, { getBlob, assetBase, wasmUrl, onProgress, debugFrames, audioOnly, encOpts: encoderOptions, forceFramePath, toDisk, segmentSeconds, whenVisible, testFault });
    this.edl = plan.edl;
    this.specs = [...plan.specs].sort((a, b) => a.idx - b.idx);
    this.fps = Number(plan.fps) || 30;
    this.W = plan.size.w; this.H = plan.size.h;
    this.bitrate = Math.round(this.W * this.H * this.fps * 0.15);
    this.stats = { chunks: [], sources: [], segments: 0, retries: [] };
    this.assets = new Assets({ getBlob, assetBase, W: this.W, H: this.H, stats: this.stats, footage: new Set(this.specs.map((s) => s.spec.sourceUrl).filter(Boolean)) });
    this.framePath = null; this.fullRange = false; this.debug = [];
    let first = 0;
    this.shots = this.specs.map(({ idx, spec }) => { const s = { idx, spec, first, end: first + spec.frames }; first = s.end; return s; });
    this.totalFrames = first;
  }

  async run() {
    const began = performance.now(), { W, H, fps } = this;
    this.videoCodec = await getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "av1"], { width: W, height: H });
    this.audioCodec = await getFirstEncodableAudioCodec(["aac", "opus"], { numberOfChannels: 2, sampleRate: RATE });
    if (!this.videoCodec) throw new Error("This device can't encode video.");
    if (!this.audioCodec) throw new Error("This device can't encode audio.");

    this.mixer = this.makeMixer();
    if (this.audioOnly) return { track: await this.wholeTrack() };

    const fonts = await Promise.all(FONT_FILES.map(async (file) => { const res = await fetch(this.assetBase + "fonts/" + file); return res.ok ? res.arrayBuffer() : null; }));
    this.captions = await CaptionRenderer.create({ width: W, height: H, fonts: fonts.filter(Boolean), wasmUrl: this.wasmUrl });

    await this.openOutput();
    await this.mixer.start();
    // Said out loud: a song that can't be read is otherwise just missing from the result.
    this.stats.music = !this.edl.music ? "none" : this.mixer.music ? "mixed" : "unreadable";
    const length = this.segmentSeconds ? Math.round(this.segmentSeconds / 2) * 2 * fps : segmentLength(fps, this.bitrate);
    const segments = planSegments(this.totalFrames, length);
    this.stats.segments = segments.length;
    for (let i = 0; i < segments.length; i++) await this.write(await this.makeSegment(segments[i], i));
    this.videoOut.close();
    this.onProgress({ stage: "audio", done: 0, total: 1 });
    await this.writeAudio(Infinity);
    this.audioOut.close();
    await this.output.finalize();
    this.finished = true;
    this.onProgress({ stage: "audio", done: 1, total: 1 });

    return {
      ...this.file.result(), videoCodec: this.videoCodec, audioCodec: this.audioCodec, frames: this.totalFrames,
      stats: { ...this.stats, framePath: this.framePath, wroteTo: this.file.kind, totalMs: Math.round(performance.now() - began), duration: this.totalFrames / fps },
      debug: this.debug,
    };
  }

  async openOutput() {
    const seconds = this.totalFrames / this.fps;
    this.priming = this.stats.audioPrimingSamples = await encoderPriming(this.audioCodec, RATE);
    this.file = await openOutputFile({ toDisk: this.toDisk, expectedBytes: (seconds * (this.bitrate + AUDIO_BITRATE)) / 8 });
    this.videoOut = new EncodedVideoPacketSource(this.videoCodec);
    this.audioOut = new AudioSampleSource({ codec: this.audioCodec, bitrate: AUDIO_BITRATE });
    // Room for the index is set aside at the front, so the file starts playing at once
    // wherever it is watched, without the whole of it being held back until the end.
    this.output = new Output({ format: new Mp4OutputFormat({ fastStart: "reserve" }), target: this.file.target });
    this.output.addVideoTrack(this.videoOut, { frameRate: this.fps, maximumPacketCount: this.totalFrames + 8 });
    const perPacket = this.audioCodec === "aac" ? 1024 : 480;
    this.output.addAudioTrack(this.audioOut, { maximumPacketCount: Math.ceil((this.mixer.total + 8192) / perPacket) + 64 });
    await this.output.start();
  }

  // ── picture ──

  async makeSegment(range, no) {
    for (let attempt = 1; ; attempt++) {
      const session = new GpuSession({ codec: this.videoCodec, bitrate: this.bitrate, encOpts: this.encOpts, fps: this.fps, W: this.W, H: this.H });
      const chunks = [];
      this.segmentDebug = [];
      try {
        for (const shot of this.shots) {
          if (shot.end <= range.from || shot.first >= range.to) continue;
          const lo = Math.max(range.from, shot.first) - shot.first, hi = Math.min(range.to, shot.end) - shot.first;
          chunks.push(await (shot.spec.kind === "still" ? drawStillShot : drawFootage)(this, session, shot, lo, hi));
        }
        if (this.testFault) this.testFault(session, no, attempt);
        const packets = await session.finish();
        this.stats.chunks.push(...chunks);
        this.debug.push(...this.segmentDebug);
        return packets;
      } catch (e) {
        const why = String((e && e.message) || e).split("\n")[0];
        this.stats.retries.push({ segment: no, attempt, why: why.slice(0, 160) });
        if (attempt >= TRIES || PERMANENT.test(why)) throw e;
        console.warn("[engine] segment " + (no + 1) + " again: " + why);
        // Usually the page went to the background and the browser took the encoder or the
        // graphics context away. Wait until she is back, then make this part again.
        await new Promise((done) => setTimeout(done, 1000 * attempt));
        await this.whenVisible();
        await this.assets.refresh();
      } finally { await session.dispose(); }
    }
  }

  // Called by each shot once its first picture can be had. The first time, that picture is
  // used to find the fastest way from canvas to encoder on this device.
  async ready(session, firstPicture) {
    if (session.submitter) return;
    if (!this.framePath) {
      this.framePath = "canvas";
      let shown = null;
      try {
        shown = await firstPicture();
        if (shown) {
          const bench = await benchmarkFramePaths({ pipe: session.pipe, canvas: session.canvas, frame: shown.frame, rotate: shown.rotate, codec: this.videoCodec,
            bitrate: this.bitrate, encOpts: this.encOpts, fps: this.fps, W: this.W, H: this.H, paths: this.forceFramePath ? [this.forceFramePath] : undefined });
          this.stats.pipelineBench = bench.results;
          this.framePath = bench.path; this.fullRange = this.stats.nv12FullRange = bench.fullRange;
        }
      } catch (e) { this.stats.pipelineBench = [{ error: String((e && e.message) || e).slice(0, 120) }]; }
      finally { if (shown) shown.done(); }
    }
    await session.start(this.framePath, this.fullRange);
  }

  async emit(session, frameNo) {
    if (this.debugFrames.includes(frameNo)) this.segmentDebug.push({ frame: frameNo, rgba: session.pipe.read() });
    await session.push(frameNo / this.fps, frameNo % (this.fps * 2) === 0);
    if (frameNo % 10 === 9) { session.check(); this.onProgress({ stage: "video", done: frameNo + 1, total: this.totalFrames }); }
  }

  // ── writing ──

  async write(packets) {
    for (const { packet, meta } of packets) {
      this.sameEncoder(meta);
      await this.videoOut.add(packet, meta);
      await this.writeAudio(packet.timestamp);
    }
  }
  // A file describes its video once, at the top. Every segment's encoder must agree with it.
  sameEncoder(meta) {
    const d = meta && meta.decoderConfig && meta.decoderConfig.description;
    if (!d) return;
    const bytes = String(new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d));
    if (this.encoderSays == null) this.encoderSays = bytes;
    else if (this.encoderSays !== bytes) throw new Error("the video encoder changed its settings part-way");
  }

  // ── sound ──

  makeMixer() {
    const { edl } = this, faceless = String(edl.style || "") === "faceless", seconds = this.totalFrames / this.fps;
    const pieces = faceless
      ? edl.voice ? [{ kind: "bridge", url: edl.voice, trim: 0, dur: seconds }] : []
      : this.specs.map(({ spec }) => spec.kind === "bridge"
        ? { kind: "bridge", url: spec.sourceUrl, trim: Number(spec.trimStart) || 0, dur: spec.frames / this.fps }
        : { kind: "segment", clip: spec.clip, s: Number(spec.startSec) || 0, dur: spec.frames / this.fps });
    return new SoundtrackMixer({ pieces, sources: edl.sources || [], gains: edl.gains || {}, music: edl.music || null,
      musicDb: Number.isFinite(Number(edl.musicDb)) ? Number(edl.musicDb) : -20, totalSeconds: faceless ? seconds : null,
      muteFootage: MUSIC_ONLY.includes(String(edl.style || "")), openAudio: this.assets.openAudio, openMusic: this.assets.openMusic });
  }
  // Mixes and encodes until the sound has caught up with `until` seconds of picture.
  async writeAudio(until) {
    while (this.mixer.at < this.mixer.total && this.mixer.at / RATE <= until) {
      const at = this.mixer.at, [L, R] = await this.mixer.read(RATE), data = new Float32Array(L.length * 2);
      data.set(L); data.set(R, L.length);
      const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: RATE, timestamp: (at - this.priming) / RATE });
      await this.audioOut.add(sample);
      sample.close();
    }
  }
  async wholeTrack() {
    await this.mixer.start();
    const out = [new Float32Array(this.mixer.total), new Float32Array(this.mixer.total)];
    for (let at = 0, b; (b = await this.mixer.read(RATE)); at += b[0].length) { out[0].set(b[0], at); out[1].set(b[1], at); }
    return out;
  }

  async close() {
    try { await this.mixer.close(); } catch {}
    if (!this.finished && this.output) { try { await this.output.cancel(); } catch {} await this.file.discard(); }
    await this.assets.close();
  }
}
