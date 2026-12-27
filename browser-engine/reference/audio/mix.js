import { resample } from "./resample.js";
import { dbToGain, fade, limiter, sidechainCompress } from "./dynamics.js";
import { integratedLoudness } from "./loudness.js";

export async function mixSoundtrack({
  pieces: pieces,
  sources: sources,
  gains = {},
  music = null,
  muteFootage = false,
  readAudio: readAudio,
  onProgress: onProgress,
  musicDb = -20,
  totalSeconds = null,
}) {
  let seconds = totalSeconds ?? pieces.reduce((t, p) => t + p.dur, 0);
  let len = Math.round(seconds * 48e3);
  let voice = [new Float32Array(len), new Float32Array(len)];
  let at = 0;
  for (let i = 0; i < pieces.length; i++) {
    let piece = pieces[i];
    let pieceLen = Math.round(piece.dur * 48e3);
    let url = piece.kind === "bridge" ? piece.url : sources[piece.clip];
    let startSec = piece.kind === "bridge" ? piece.trim || 0 : piece.s;
    let gain = piece.kind === "bridge" ? 1 : dbToGain(Number(gains[piece.clip]) || 0);
    let audio = null;
    try {
      audio = await readAudio(url, startSec, piece.dur);
    } catch {
      audio = null;
    }
    if (audio && audio.channels.length) {
      let resampled = audio.channels.map((ch) => resample(ch, audio.rate, 48e3));
      let left = resampled[0];
      let right = resampled[1] || resampled[0];
      for (let k = 0; k < pieceLen && k < left.length; k++) {
        voice[0][at + k] = left[k] * gain;
        voice[1][at + k] = right[k] * gain;
      }
    }
    at += pieceLen;
    if (onProgress) {
      onProgress((i + 1) / pieces.length);
    }
  }
  if (muteFootage) {
    let score = [new Float32Array(len), new Float32Array(len)];
    if (!music) {
      return score;
    }
    let audio = await readAudio(music, 0, null);
    if (!audio) {
      return score;
    }
    let channels = audio.channels.map((ch) => resample(ch, audio.rate, 48e3));
    let left = channels[0];
    let right = channels[1] || channels[0];
    for (let k = 0; k < len; k++) {
      let m = k % left.length;
      score[0][k] = left[m];
      score[1][k] = right[m];
    }
    fade(score, 0, 1.5, "in");
    fade(score, Math.max(0, seconds - 2.5), 2.5, "out");
    let lufs = integratedLoudness(score);
    if (Number.isFinite(lufs)) {
      let gain = dbToGain(-12 - lufs);
      for (let ch = 0; ch < 2; ch++) {
        for (let k = 0; k < len; k++) {
          score[ch][k] *= gain;
        }
      }
    }
    return limiter(
      limiter(score, dbToGain(-1), 48e3, {
        autoLevel: false,
        compensate: true,
      }),
      0.95,
    );
  }
  if (!music) {
    return voice;
  }
  let audio2 = await readAudio(music, 0, null);
  if (!audio2) {
    return voice;
  }
  let channels2 = audio2.channels.map((ch) => resample(ch, audio2.rate, 48e3));
  let bed = [new Float32Array(len), new Float32Array(len)];
  let left2 = channels2[0];
  let right2 = channels2[1] || channels2[0];
  let gain2 = dbToGain(musicDb);
  for (let k = 0; k < len; k++) {
    let m = k % left2.length;
    bed[0][k] = left2[m] * gain2;
    bed[1][k] = right2[m] * gain2;
  }
  fade(bed, 0, 1.5, "in");
  fade(bed, Math.max(0, seconds - 2.5), 2.5, "out");
  let ducked = sidechainCompress(bed, voice, {
    threshold: 0.03,
    ratio: 12,
    attack: 15,
    release: 400,
  });
  let mixed = [new Float32Array(len), new Float32Array(len)];
  for (let ch = 0; ch < 2; ch++) {
    for (let k = 0; k < len; k++) {
      mixed[ch][k] = voice[ch][k] + ducked[ch][k];
    }
  }
  return limiter(mixed, 0.95);
}
