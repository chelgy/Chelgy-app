// Everything a render reads: footage, looks, fonts, film burns. Opened once, kept for the
// whole render, and independent of the graphics context.
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from "mediabunny";
import { mp3StartOffset } from "./audio/priming.js";
import { LoopedStream, PcmStream } from "./audio/pcm-stream.js";
import { describeSource } from "./clip-reader.js";

const safeName = (file) => String(file).replace(/[^a-zA-Z0-9._-]/g, "");

export class Assets {
  constructor({ getBlob, assetBase, W, H, stats, footage }) {
    Object.assign(this, { getBlob, assetBase, W, H, stats, footage });
    this.sources = new Map(); this.overlays = new Map(); this.titleFonts = new Map(); this.sounds = new Map();
  }
  once(map, key, make) { if (!map.has(key)) map.set(key, make()); return map.get(key); }

  readLut = async (file) => {
    const res = await fetch(this.assetBase + "luts/" + file);
    return res.ok ? res.text() : null;
  };

  source(url) {
    return this.once(this.sources, url, async () => {
      const blob = await this.getBlob(url);
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      const v = await input.getPrimaryVideoTrack(), a = await input.getPrimaryAudioTrack();
      if (v) this.stats.sources.push({ url, ...(await describeSource(v, blob)) });
      return {
        input, v, a, blob,
        vStart: v ? await v.getFirstTimestamp() : 0,
        aStart: a ? await a.getFirstTimestamp() : 0,
        vSink: v ? new VideoSampleSink(v) : null,
      };
    });
  }
  // Decoders opened before a failure may be dead too.
  async refresh() { for (const s of this.sources.values()) { const src = await s; if (src.v) { src.vSink = new VideoSampleSink(src.v); src.pSink = null; } } }

  openAudio = async (url, from, seconds) => {
    // A clip is always timed from its first picture, so go through source() for footage.
    const src = this.footage.has(url) ? await this.source(url) : await this.once(this.sounds, url, async () => {
      const blob = await this.getBlob(url);
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      const a = await input.getPrimaryAudioTrack();
      return { input, a, blob, aStart: a ? await a.getFirstTimestamp() : 0 };
    });
    if (!src.a) return null;
    const start = (src.v ? src.vStart : Math.max(0, src.aStart)) + (await mp3StartOffset(src.a, src.blob)) + from;
    return PcmStream.open(src.a, start, seconds);
  };
  openMusic = (url) => LoopedStream.open(() => this.openAudio(url, 0, null));

  overlay(file) {
    const { W, H } = this, name = safeName(file);
    return this.once(this.overlays, name, async () => {
      try {
        const res = await fetch(this.assetBase + "overlays/" + name);
        if (!res.ok) return [];
        const track = await new Input({ source: new BlobSource(await res.blob()), formats: ALL_FORMATS }).getPrimaryVideoTrack();
        if (!track) return [];
        const frames = [];
        for await (const sample of new VideoSampleSink(track).samples()) {
          const scaled = new OffscreenCanvas(W, H), ctx = scaled.getContext("2d");
          const w = sample.displayWidth, h = sample.displayHeight, zoom = Math.max(W / w, H / h);
          ctx.imageSmoothingQuality = "high";
          const frame = sample.toVideoFrame();
          ctx.drawImage(frame, (W - w * zoom) / 2, (H - h * zoom) / 2, w * zoom, h * zoom);
          frame.close(); sample.close();
          frames.push(scaled.transferToImageBitmap());
        }
        return frames;
      } catch { return []; }
    });
  }

  titleFont(file) {
    const name = safeName(file || "Monoton-Regular.ttf");
    return this.once(this.titleFonts, name, async () => {
      try {
        const res = await fetch(this.assetBase + "fonts/" + name);
        if (!res.ok) return null;
        const family = "ChelgyTitle" + this.titleFonts.size, face = new FontFace(family, await res.arrayBuffer());
        await face.load(); self.fonts.add(face);
        return family;
      } catch { return null; }
    });
  }

  async close() {
    for (const map of [this.sources, this.sounds]) for (const s of map.values()) try { (await s).input.dispose?.(); } catch {}
    for (const o of this.overlays.values()) for (const f of await o) f.close();
  }
}
