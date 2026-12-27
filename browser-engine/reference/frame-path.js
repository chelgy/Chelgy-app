import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from "mediabunny";

var MAX_IN_FLIGHT = 2;

export var FrameSubmitter = class {
  constructor(path, pipe, canvas, fps, width, height) {
    this.path = path;
    this.pipe = pipe;
    this.canvas = canvas;
    this.fps = fps;
    this.W = width;
    this.H = height;
    this.pending = [];
    pipe.setNV12(path === "nv12");
  }
  async push(encoder, timestamp, keyFrame) {
    let began = performance.now();
    if (this.path !== "nv12") {
      let sample;
      if (this.path === "bitmap") {
        let bitmap = this.canvas.transferToImageBitmap();
        let frame = new VideoFrame(bitmap, {
          timestamp: Math.round(timestamp * 1e6),
          duration: Math.round(1e6 / this.fps),
        });
        bitmap.close();
        sample = new VideoSample(frame);
      } else {
        sample = new VideoSample(this.canvas, {
          timestamp: timestamp,
          duration: 1 / this.fps,
        });
      }
      let handedOff = performance.now();
      await encoder.add(
        sample,
        keyFrame
          ? {
              keyFrame: true,
            }
          : void 0,
      );
      sample.close();
      return {
        handoffMs: handedOff - began,
        encodeMs: performance.now() - handedOff,
      };
    }
    this.pending.push({
      ticket: this.pipe.submitNV12(),
      ts: timestamp,
      keyFrame: keyFrame,
    });
    let handoffMs = performance.now() - began;
    let encodeMs = 0;
    if (this.pending.length > MAX_IN_FLIGHT) {
      let drained = await this.drainOne(encoder);
      handoffMs += drained.handoffMs;
      encodeMs += drained.encodeMs;
    }
    return {
      handoffMs: handoffMs,
      encodeMs: encodeMs,
    };
  }
  async drainOne(encoder) {
    let job = this.pending.shift();
    let began = performance.now();
    let pixels = await this.pipe.collectNV12(job.ticket);
    let frame = new VideoFrame(pixels, {
      format: "NV12",
      codedWidth: this.W,
      codedHeight: this.H,
      timestamp: Math.round(job.ts * 1e6),
      duration: Math.round(1e6 / this.fps),
      colorSpace: {
        primaries: "bt709",
        transfer: "bt709",
        matrix: "bt709",
        fullRange: !!this.pipe.nv12Full,
      },
    });
    let sample = new VideoSample(frame);
    let handedOff = performance.now();
    await encoder.add(
      sample,
      job.keyFrame
        ? {
            keyFrame: true,
          }
        : void 0,
    );
    sample.close();
    return {
      handoffMs: handedOff - began,
      encodeMs: performance.now() - handedOff,
    };
  }
  async flush(encoder) {
    for (; this.pending.length;) {
      await this.drainOne(encoder);
    }
  }
};

export async function benchmarkFramePaths({
  pipe: pipe,
  canvas: canvas,
  frame: frame,
  rotate: rotate,
  codec: codec,
  bitrate: bitrate,
  encOpts: encOpts,
  fps: fps,
  W: W,
  H: H,
  n = 30,
  paths = ["canvas", "bitmap", "nv12"],
}) {
  let results = [];
  for (let path of paths) {
    try {
      let output = new Output({
        format: new Mp4OutputFormat(),
        target: new BufferTarget(),
      });
      let reportedColor = null;
      let encoder = new VideoSampleSource({
        codec: codec,
        bitrate: bitrate,
        keyFrameInterval: 2,
        ...(encOpts || {}),
        onEncodedPacket: (packet, meta) => {
          if (!reportedColor && meta && meta.decoderConfig) {
            reportedColor = meta.decoderConfig.colorSpace || {};
          }
        },
      });
      output.addVideoTrack(encoder, {
        frameRate: fps,
      });
      await output.start();
      let submitter = new FrameSubmitter(path, pipe, canvas, fps, W, H);
      let gpuMs = 0;
      let handoffMs = 0;
      let encodeMs = 0;
      let began = performance.now();
      for (let i = 0; i < n; i++) {
        let t0 = performance.now();
        let videoFrame = frame.toVideoFrame();
        pipe.draw(videoFrame, rotate);
        videoFrame.close();
        pipe.gl.finish();
        let t1 = performance.now();
        let times = await submitter.push(encoder, i / fps, i === 0);
        if (i >= 6) {
          gpuMs += t1 - t0;
          handoffMs += times.handoffMs;
          encodeMs += times.encodeMs;
        }
      }
      await submitter.flush(encoder);
      encoder.close();
      await output.finalize();
      let counted = n - 6;
      results.push({
        path: path,
        fps: Math.round(n / ((performance.now() - began) / 1e3)),
        gpuMs: +(gpuMs / counted).toFixed(1),
        handoffMs: +(handoffMs / counted).toFixed(1),
        encodeMs: +(encodeMs / counted).toFixed(1),
        encoderSays: reportedColor
          ? {
              fullRange: reportedColor.fullRange ?? null,
              matrix: reportedColor.matrix ?? null,
            }
          : null,
      });
    } catch (err) {
      results.push({
        path: path,
        fps: 0,
        error: String((err && err.message) || err).slice(0, 160),
      });
    }
  }
  pipe.setNV12(false);
  let best = results.filter((b) => b.fps > 0).sort((b, y) => y.fps - b.fps)[0];
  let nv12 = results.find((b) => b.path === "nv12");
  let fullRange = !!(nv12 && nv12.encoderSays && nv12.encoderSays.fullRange === true);
  return {
    results: results,
    path: best ? best.path : "canvas",
    fullRange: fullRange,
  };
}
