// The soundtrack, mixed as it is needed.
//
// Same mix as the render server's: each clip at its own gain, the music underneath and
// ducked by the voice, then the limiter. Two parts of that depend on the whole length:
//   - ducking and limiting carry their state from one block to the next, so where the
//     blocks fall makes no difference to the sound;
//   - levelling a music-only video (fashion, music video) needs the loudness of the whole
//     song, so that is measured first, in a pass of its own, and then applied.
import { LIMITER_DELAY, createCompressor, createLimiter, dbToGain, fade } from "./dynamics.js";
import { LoudnessMeter } from "./loudness.js";

const RATE = 48e3;

export class SoundtrackMixer {
  // openAudio(url, fromSeconds, seconds | null) -> PcmStream | null
  // openMusic(url) -> LoopedStream | null
  constructor({ pieces, sources, gains = {}, music = null, musicDb = -20, muteFootage = false, totalSeconds = null, openAudio, openMusic, onProgress = () => {} }) {
    Object.assign(this, { pieces, sources, gains, musicUrl: music, musicDb, muteFootage, openAudio, openMusic, onProgress });
    this.seconds = totalSeconds ?? pieces.reduce((t, p) => t + p.dur, 0);
    this.total = Math.round(this.seconds * RATE);
    this.at = 0;                            // samples handed out so far
    this.pieceNo = 0; this.piece = null;
  }

  async start() {
    this.music = this.musicUrl ? await this.openMusic(this.musicUrl) : null;
    if (!this.music) return;
    if (!this.muteFootage) {
      this.duck = createCompressor({ threshold: 0.03, ratio: 12, attack: 15, release: 400 });
      this.limit = createLimiter(0.95);
      return;
    }
    const meter = new LoudnessMeter();
    for (let at = 0; at < this.total; at += RATE) {
      const n = Math.min(RATE, this.total - at), block = await this.music.read(n);
      this.fades(block, at); meter.push(block);
      if ((at / RATE) % 30 === 0) this.onProgress(at / this.total);
    }
    await this.music.close();
    this.music = await this.openMusic(this.musicUrl);
    const lufs = meter.value();
    this.level = Number.isFinite(lufs) ? dbToGain(-12 - lufs) : null;
    this.ceiling = createLimiter(dbToGain(-1), RATE, { autoLevel: false });
    this.limit = createLimiter(0.95);
    this.fed = 0; this.skip = Math.min(LIMITER_DELAY, this.total); this.queue = [];
  }

  fades(block, at) {
    fade(block, at, 0, 1.5, "in");
    fade(block, at, Math.max(0, this.seconds - 2.5), 2.5, "out");
  }

  // The next `n` samples, or fewer at the end, or null once it is finished.
  async read(n) {
    n = Math.min(n, this.total - this.at);
    if (n <= 0) return null;
    const out = this.muteFootage ? await this.musicOnly(n) : await this.mixed(n);
    this.at += n;
    return out;
  }

  async mixed(n) {
    const voice = await this.voice(n);
    if (!this.music) return voice;
    const bed = await this.music.read(n), gain = dbToGain(this.musicDb);
    for (const ch of bed) for (let i = 0; i < n; i++) ch[i] *= gain;
    this.fades(bed, this.at);
    const ducked = this.duck(bed, voice);
    for (let ch = 0; ch < 2; ch++) for (let i = 0; i < n; i++) ducked[ch][i] = voice[ch][i] + ducked[ch][i];
    return this.limit(ducked);
  }

  async musicOnly(n) {
    const out = [new Float32Array(n), new Float32Array(n)];
    if (!this.music) return out;
    let at = 0;
    while (at < n) {
      if (!this.queue.length) this.queue.push(await this.levelled());
      const head = this.queue[0], take = Math.min(n - at, head[0].length);
      for (let ch = 0; ch < 2; ch++) { out[ch].set(head[ch].subarray(0, take), at); head[ch] = head[ch].subarray(take); }
      if (!head[0].length) this.queue.shift();
      at += take;
    }
    return out;
  }
  // One more second through the ceiling limiter, lined back up with the picture.
  async levelled() {
    if (this.fed >= this.total) return this.limit([new Float32Array(this.tailLeft()), new Float32Array(this.tailLeft())]);
    const n = Math.min(RATE, this.total - this.fed), block = await this.music.read(n);
    this.fades(block, this.fed);
    if (this.level != null) for (const ch of block) for (let i = 0; i < n; i++) ch[i] *= this.level;
    this.fed += n;
    let held = this.ceiling(block);
    const drop = Math.min(this.skip, n);
    this.skip -= drop;
    held = held.map((c) => c.subarray(drop));
    return this.limit(held);
  }
  tailLeft() { return Math.min(LIMITER_DELAY, this.total); }

  // The clips' own sound, end to end. A clip that can't be read is silent, not an error.
  async voice(n) {
    const out = [new Float32Array(n), new Float32Array(n)];
    let at = 0;
    while (at < n && (this.piece || this.pieceNo < this.pieces.length)) {
      if (!this.piece) {
        const p = this.pieces[this.pieceNo++], bridge = p.kind === "bridge";
        this.piece = { left: Math.round(p.dur * RATE), gain: bridge ? 1 : dbToGain(Number(this.gains[p.clip]) || 0), stream: null };
        try { this.piece.stream = await this.openAudio(bridge ? p.url : this.sources[p.clip], bridge ? p.trim || 0 : p.s, p.dur); } catch {}
      }
      const { stream, gain } = this.piece, take = Math.min(n - at, this.piece.left);
      if (stream && take) {
        try {
          const got = await stream.read(take);
          for (let ch = 0; ch < 2; ch++) for (let i = 0; i < got[ch].length; i++) out[ch][at + i] = got[ch][i] * gain;
        } catch { this.piece.stream = null; }
      }
      at += take; this.piece.left -= take;
      if (!this.piece.left) { if (stream) await stream.close(); this.piece = null; this.onProgress(this.pieceNo / this.pieces.length); }
    }
    return out;
  }

  async close() {
    if (this.piece && this.piece.stream) await this.piece.stream.close();
    if (this.music) await this.music.close();
  }
}
