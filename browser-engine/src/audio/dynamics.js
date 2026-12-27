function hermite(r, e, t, i, n, s, a) {
  let o = t - e;
  let c = (r - e) / o;
  s *= o;
  a *= o;
  let u = c * c;
  let l = u * c;
  let d = i;
  let f = s;
  let h = -3 * i - 2 * s + 3 * n - a;
  return (2 * i + s - 2 * n + a) * l + h * u + f * c + d;
}

// Call the returned function with consecutive blocks; it remembers where it was.
export function createCompressor(
  { threshold: threshold, ratio: ratio, attack: attack, release: release, knee = 2.82843, makeup = 1 },
  rate = 48e3,
) {
  let logThreshold = Math.log(threshold);
  let kneeStart = threshold / Math.sqrt(knee);
  let kneeStop = threshold * Math.sqrt(knee);
  let kneeStartSq = kneeStart * kneeStart;
  let logKneeStart = Math.log(kneeStart);
  let logKneeStop = Math.log(kneeStop);
  let compressedStart = (logKneeStart - logThreshold) / ratio + logThreshold;
  let compressedStop = (logKneeStop - logThreshold) / ratio + logThreshold;
  let attackCoef = Math.min(1, 1 / ((attack * rate) / 4e3));
  let releaseCoef = Math.min(1, 1 / ((release * rate) / 4e3));
  let gainFor = (levelSq) => {
    let slope = Math.log(levelSq) * 0.5;
    let g = (slope - logThreshold) / ratio + logThreshold;
    let tail = 1 / ratio;
    if (knee > 1 && slope < logKneeStop) {
      g = hermite(slope, logKneeStart, logKneeStop, logKneeStart, compressedStop, 1, tail);
    }
    return Math.exp(g - slope);
  };
  let envelope = 0;
  return (input, sidechain) => {
    let len = input[0].length;
    let out = [new Float32Array(len), new Float32Array(len)];
    for (let i = 0; i < len; i++) {
      let level = (Math.abs(sidechain[0][i] || 0) + Math.abs(sidechain[1][i] || 0)) / 2;
      level *= level;
      envelope += (level - envelope) * (level > envelope ? attackCoef : releaseCoef);
      let gain = 1;
      if (envelope > 0 && envelope > kneeStartSq) {
        gain = gainFor(envelope);
      }
      out[0][i] = input[0][i] * gain * makeup;
      out[1][i] = input[1][i] * gain * makeup;
    }
    return out;
  };
}

// Look-ahead limiter. Like the compressor, call it with consecutive blocks. Its output runs
// `LIMITER_DELAY` samples behind its input; the mixer lines it back up where that matters.
export var LIMITER_DELAY = 239;

export function createLimiter(limit = 0.95, rate = 48e3, { autoLevel = true } = {}) {
  let release = 0.05;
  let attack = 0.005;
  let outGain = autoLevel ? 1 / limit : 1;
  let bufferSize = Math.floor(rate * attack * 2);
  bufferSize -= bufferSize % 2;
  let capacity = Math.floor((rate * 2 * 100) / 1e3) + 2;
  let buffer = new Float64Array(capacity);
  let nextDelta = new Float64Array(capacity);
  let nextPos = new Int32Array(capacity).fill(-1);
  let pos = 0;
  let att = 1;
  let delta = 0;
  let nextIter = 0;
  let nextLen = 0;
  let releaseDelta = (patt) => (1 - patt) / (rate * release);
  return (input) => {
    let len = input[0].length;
    let out = [new Float32Array(len), new Float32Array(len)];
    for (let i = 0; i < len; i++) {
      let peak = 0;
      for (let ch = 0; ch < 2; ch++) {
        let v = input[ch][i];
        buffer[pos + ch] = v;
        peak = Math.max(peak, Math.abs(v));
      }
      if (peak > limit) {
        let patt = Math.min(limit / peak, 1);
        let rdelta = releaseDelta(patt);
        let newDelta = ((limit / peak - att) / bufferSize) * 2;
        let found = false;
        let j;
        if (newDelta < delta) {
          delta = newDelta;
          nextPos[0] = pos;
          nextPos[1] = -1;
          nextDelta[0] = rdelta;
          nextLen = 1;
          nextIter = 0;
        } else {
          for (j = nextIter; j < nextIter + nextLen; j++) {
            let slot = j % bufferSize;
            let peakThen = 0;
            for (let ch = 0; ch < 2; ch++) {
              peakThen = Math.max(peakThen, Math.abs(buffer[nextPos[slot] + ch]));
            }
            let pdelta =
              (limit / peak - limit / peakThen) / (((bufferSize - nextPos[slot] + pos) % bufferSize) / 2);
            if (pdelta < nextDelta[slot]) {
              nextDelta[slot] = pdelta;
              found = true;
              break;
            }
          }
          if (found) {
            nextLen = j - nextIter + 1;
            nextPos[(nextIter + nextLen) % bufferSize] = pos;
            nextDelta[(nextIter + nextLen) % bufferSize] = rdelta;
            nextPos[(nextIter + nextLen + 1) % bufferSize] = -1;
            nextLen++;
          }
        }
      }
      let readPos = (pos + 2) % bufferSize;
      peak = 0;
      for (let ch = 0; ch < 2; ch++) {
        peak = Math.max(peak, Math.abs(buffer[readPos + ch]));
      }
      att += delta;
      let sample = [buffer[readPos] * att, buffer[readPos + 1] * att];
      if (readPos === nextPos[nextIter]) {
        delta = nextDelta[nextIter];
        att = limit / peak;
        nextLen -= 1;
        nextPos[nextIter] = -1;
        nextIter = (nextIter + 1) % bufferSize;
      }
      if (att > 1) {
        att = 1;
        delta = 0;
        nextIter = 0;
        nextLen = 0;
        nextPos[0] = -1;
      }
      if (att <= 0) {
        att = 1e-13;
        delta = (1 - att) / (rate * release);
      }
      if (att !== 1 && 1 - att < 1e-13) {
        att = 1;
      }
      if (delta !== 0 && Math.abs(delta) < 1e-14) {
        delta = 0;
      }
      for (let ch = 0; ch < 2; ch++) {
        out[ch][i] = Math.max(-limit, Math.min(limit, sample[ch])) * outGain;
      }
      pos = (pos + 2) % bufferSize;
    }
    return out;
  };
}

// `at` is where this block sits in the finished soundtrack.
export function fade(track, at, startSec, durSec, direction, rate = 48e3) {
  let start = Math.round(startSec * rate);
  let length = Math.max(1, Math.round(durSec * rate));
  for (let ch = 0; ch < track.length; ch++) {
    let samples = track[ch];
    if (direction === "in") {
      for (let i = 0; i < samples.length; i++) {
        let k = at + i - start;
        if (k < length) {
          samples[i] *= k < 0 ? 0 : k / length;
        }
      }
    } else {
      for (let i = 0; i < samples.length; i++) {
        let k = at + i - start;
        if (k >= 0) {
          samples[i] *= k >= length ? 0 : 1 - k / length;
        }
      }
    }
  }
}

export var dbToGain = (r) => Math.pow(10, r / 20);
