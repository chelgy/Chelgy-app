// Reading sound a little at a time.
//
// The old mixer decoded every clip and the whole song into memory before mixing a single
// second: about 23 MB per minute per copy, and it kept five or six copies. These readers
// hold a few seconds instead and give the same samples: same placement by timestamp, same
// resampling filter, same arithmetic in the same order.
import { AudioSampleSink } from "mediabunny";
import { resampleFilter, PHASES } from "./resample.js";

const RATE = 48e3;

// Decoded audio laid out on its own clock: gaps become silence, a later packet wins where
// two overlap, and anything outside [0, length) is dropped. Yields contiguous blocks.
async function* placedBlocks(samples, start, seconds, info) {
  let held = null, heldAt = 0, at = 0, lastTs = 0, lastLen = 0;
  const limit = () => (seconds == null ? Infinity : Math.round(seconds * info.rate));
  const silence = (n) => Array.from({ length: info.channels }, () => new Float32Array(n));
  function* emit(block, from) {
    // `from` is the block's own position; `at` is how far we have got.
    const lo = Math.max(0, at - from), hi = Math.min(block[0].length, limit() - from);
    if (hi > lo) { at = from + hi; yield block.map((c) => c.subarray(lo, hi)); }
  }
  function* pad(to) {
    while (at < to) { const n = Math.min(RATE, to - at); at += n; yield silence(n); }
  }
  for await (const sample of samples) {
    const planes = [];
    try {
      info.rate = sample.sampleRate; info.channels = sample.numberOfChannels;
      for (let ch = 0; ch < info.channels; ch++) {
        const plane = new Float32Array(sample.numberOfFrames);
        sample.copyTo(plane, { planeIndex: ch, format: "f32-planar" });
        planes.push(plane);
      }
      lastTs = sample.timestamp; lastLen = sample.numberOfFrames;
    } finally { sample.close(); }
    const offset = Math.round((lastTs - start) * info.rate);
    if (held) {
      const keep = Math.max(0, Math.min(held[0].length, offset - heldAt));
      yield* emit(held.map((c) => c.subarray(0, keep)), heldAt);
      if (offset > at) yield* pad(Math.min(offset, limit()));
    } else if (offset > 0) yield* pad(Math.min(offset, limit()));
    held = planes; heldAt = offset;
  }
  if (!held) return;
  const end = seconds == null ? Math.max(0, Math.round((lastTs - start) * info.rate + lastLen)) : limit();
  const room = Math.max(0, Math.min(held[0].length, end - heldAt));
  yield* emit(held.map((c) => c.subarray(0, room)), heldAt);
  yield* pad(end);
}

// The same windowed-sinc resampler as resample(), fed block by block.
async function* resampledBlocks(blocks, info) {
  let ratio = 0, filter = null, buf = null, base = 0, have = 0, out = 0;
  const run = (upto, total) => {
    const { table, taps, half } = filter, n = upto - out;
    const res = buf.map(() => new Float32Array(n));
    for (let c = 0; c < buf.length; c++) {
      const src = buf[c], dst = res[c];
      for (let i = 0; i < n; i++) {
        const pos = (out + i) / ratio, whole = Math.floor(pos);
        const row = Math.round((pos - whole) * PHASES) * taps;
        let sum = 0;
        for (let k = 0; k < taps; k++) {
          const idx = whole - half + k;
          if (idx >= 0 && idx < total) sum += src[idx - base] * table[row + k];
        }
        dst[i] = sum;
      }
    }
    out = upto;
    return res;
  };
  for await (const block of blocks) {
    if (info.rate === RATE) { yield block; continue; }
    if (!filter) { ratio = RATE / info.rate; filter = resampleFilter(ratio); buf = block.map(() => new Float32Array(0)); }
    const drop = Math.max(0, Math.min(have, Math.floor(out / ratio) - filter.half) - base);
    buf = buf.map((old, c) => {
      const next = new Float32Array(old.length - drop + block[c].length);
      next.set(old.subarray(drop)); next.set(block[c], old.length - drop);
      return next;
    });
    base += drop; have += block[0].length;
    // Everything whose filter window is fully inside what has arrived.
    let ready = Math.floor((have - filter.half - 2) * ratio);
    while (ready > out && Math.floor((ready - 1) / ratio) + filter.half >= have) ready--;
    if (ready > out) yield run(ready, Infinity);
  }
  if (filter) {
    const total = Math.round(have * ratio);
    if (total > out) yield run(total, have);
  }
}

// read(n) -> [left, right] with up to n samples at 48 kHz; shorter only at the very end.
export class PcmStream {
  constructor(blocks) { this.it = blocks[Symbol.asyncIterator](); this.block = null; this.pos = 0; this.ended = false; this.got = 0; }
  // Opens a sound. Returns null when there is nothing to hear in it.
  static async open(track, start, seconds) {
    return PcmStream.openFrom(new AudioSampleSink(track).samples(start, seconds == null ? Infinity : start + seconds), start, seconds);
  }
  static async openFrom(samples, start, seconds) {
    const info = { rate: 0, channels: 0 };
    const s = new PcmStream(resampledBlocks(placedBlocks(samples, start, seconds, info), info));
    await s.fill();
    return s.ended ? null : s;
  }
  async fill() {
    while (!this.ended && (!this.block || this.pos >= this.block[0].length)) {
      const r = await this.it.next();
      if (r.done) { this.ended = true; this.block = null; } else { this.block = r.value; this.pos = 0; }
    }
  }
  async read(n) {
    const L = new Float32Array(n), R = new Float32Array(n);
    let at = 0;
    while (at < n) {
      await this.fill();
      if (this.ended) break;
      const take = Math.min(n - at, this.block[0].length - this.pos), right = this.block[1] || this.block[0];
      L.set(this.block[0].subarray(this.pos, this.pos + take), at);
      R.set(right.subarray(this.pos, this.pos + take), at);
      this.pos += take; at += take;
    }
    this.got += at;
    return at === n ? [L, R] : [L.subarray(0, at), R.subarray(0, at)];
  }
  async close() { this.ended = true; this.block = null; try { await this.it.return(); } catch {} }
}

// A song that starts again from the top whenever it runs out.
export class LoopedStream {
  constructor(open, first) { this.open = open; this.cur = first; }
  static async open(open) { const first = await open(); return first ? new LoopedStream(open, first) : null; }
  async read(n) {
    const L = new Float32Array(n), R = new Float32Array(n);
    let at = 0;
    while (at < n) {
      const [l, r] = await this.cur.read(n - at);
      L.set(l, at); R.set(r, at); at += l.length;
      if (at < n) {
        if (!this.cur.got) throw new Error("The music file is empty.");
        await this.cur.close();
        this.cur = await this.open();
        if (!this.cur) throw new Error("The music couldn't be read again.");
      }
    }
    return [L, R];
  }
  async close() { if (this.cur) await this.cur.close(); }
}
