// Integrated loudness (ITU-R BS.1770, what ffmpeg's loudnorm measures), fed block by block.
const RATE = 48e3, BLOCK = Math.round(0.4 * RATE), HOP = Math.round(0.1 * RATE);
const SHELF = { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [1, -1.69065929318241, 0.73248077421585] };
const HIGHPASS = { b: [1, -2, 1], a: [1, -1.99004745483398, 0.99007225036621] };

function biquad({ b, a }) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  };
}

export class LoudnessMeter {
  constructor() {
    this.filters = [0, 1].map(() => [biquad(SHELF), biquad(HIGHPASS)]);
    this.tail = [new Float64Array(0), new Float64Array(0)];
    this.powers = [];                       // one number per tenth of a second
  }
  push(track) {
    const w = track.map((x, c) => {
      const y = this.filters[c][1](this.filters[c][0](x)), all = new Float64Array(this.tail[c].length + y.length);
      all.set(this.tail[c]); all.set(y, this.tail[c].length);
      return all;
    });
    let start = 0;
    for (; start + BLOCK <= w[0].length; start += HOP) {
      let power = 0;
      for (const ch of w) {
        let sum = 0;
        for (let i = start; i < start + BLOCK; i++) sum += ch[i] * ch[i];
        power += sum / BLOCK;
      }
      this.powers.push(power);
    }
    this.tail = w.map((c) => c.slice(start));
  }
  value() {
    const lufs = (p) => -0.691 + 10 * Math.log10(p), mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
    const loud = this.powers.filter((p) => lufs(p) > -70);
    if (!loud.length) return -Infinity;
    const gate = lufs(mean(loud)) - 10, kept = loud.filter((p) => lufs(p) > gate);
    return kept.length ? lufs(mean(kept)) : -Infinity;
  }
}
