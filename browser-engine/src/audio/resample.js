function besselI0(r) {
  let e = 1;
  let t = 1;
  for (let i = 1; i < 30; i++) {
    t *= (r / (2 * i)) ** 2;
    e += t;
  }
  return e;
}

export var PHASES = 1024;

var filterCache = new Map();

export function resampleFilter(ratio) {
  let key = ratio.toFixed(9);
  if (filterCache.has(key)) {
    return filterCache.get(key);
  }
  let cutoff = 0.97 * Math.min(1, ratio);
  let half = Math.ceil(32 / Math.min(1, ratio));
  let beta = 9;
  let norm = besselI0(beta);
  let taps = 2 * half + 1;
  let table = new Float32Array((PHASES + 1) * taps);
  for (let phase = 0; phase <= PHASES; phase++) {
    let frac = phase / PHASES;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      let x = k - half - frac;
      let edge = x / (half + 1);
      let window = besselI0(beta * Math.sqrt(Math.max(0, 1 - edge * edge))) / norm;
      let sinc = Math.abs(x) < 1e-9 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
      table[phase * taps + k] = sinc * window;
      sum += sinc * window;
    }
    for (let k = 0; k < taps; k++) {
      table[phase * taps + k] /= sum;
    }
  }
  let filter = {
    table: table,
    taps: taps,
    half: half,
  };
  filterCache.set(key, filter);
  return filter;
}

export function resample(input, fromRate, toRate) {
  if (fromRate === toRate) {
    return input;
  }
  let ratio = toRate / fromRate;
  let outLen = Math.round(input.length * ratio);
  let out = new Float32Array(outLen);
  let { table: table, taps: taps, half: half } = resampleFilter(ratio);
  let len = input.length;
  for (let i = 0; i < outLen; i++) {
    let pos = i / ratio;
    let base = Math.floor(pos);
    let phase = Math.round((pos - base) * PHASES);
    let row = phase * taps;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      let idx = base - half + k;
      if (idx >= 0 && idx < len) {
        sum += input[idx] * table[row + k];
      }
    }
    out[i] = sum;
  }
  return out;
}
