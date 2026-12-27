// One segment's worth of graphics context and video encoder.
import { Mp4OutputFormat, NullTarget, Output, VideoSampleSource } from "mediabunny";
import { FrameSubmitter } from "./frame-path.js";
import { EffectsRenderer } from "./gpu/effects.js";
import { FramePipeline } from "./gpu/pipeline.js";

export class GpuSession {
  constructor(settings) {
    this.settings = settings;
    this.canvas = new OffscreenCanvas(settings.W, settings.H);
    this.pipe = new FramePipeline(this.canvas);
    this.fx = null;
    this.packets = [];              // [{ packet, meta }], handed over when the segment is proven
    this.submitter = null;
  }
  get effects() { return (this.fx ||= new EffectsRenderer(this.pipe)); }

  // The encoder writes to nowhere; the packets are collected on the way past.
  async start(framePath, fullRange) {
    const { codec, bitrate, encOpts, fps, W, H } = this.settings;
    this.pipe.nv12Full = fullRange;
    this.submitter = new FrameSubmitter(framePath, this.pipe, this.canvas, fps, W, H);
    this.encoder = new VideoSampleSource({
      codec, bitrate, keyFrameInterval: 2, ...(encOpts || {}),
      onEncodedPacket: (packet, meta) => { this.packets.push({ packet, meta }); },
    });
    this.sink = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new NullTarget() });
    this.sink.addVideoTrack(this.encoder, { frameRate: fps });
    await this.sink.start();
  }
  check() { if (this.pipe.gl.isContextLost()) throw new Error("graphics context lost"); }
  async push(timestamp, keyFrame) { return this.submitter.push(this.encoder, timestamp, keyFrame); }
  async finish() {
    await this.submitter.flush(this.encoder);
    this.check();
    this.encoder.close();
    await this.sink.finalize();
    return this.packets;
  }
  async dispose() {
    try { if (this.sink && this.sink.state !== "finalized") await this.sink.cancel(); } catch {}
    // Give the memory back now rather than whenever the browser gets round to it.
    try { const ext = this.pipe.gl.getExtension("WEBGL_lose_context"); ext && ext.loseContext(); } catch {}
    this.canvas.width = this.canvas.height = 1;
    this.packets = null;
  }
}
