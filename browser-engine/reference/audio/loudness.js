export function integratedLoudness(track, rate = 48e3) {
  if (rate !== 48e3) {
    throw new Error("integratedLoudness expects 48kHz");
  }
  let shelf = {
    b: [1.53512485958697, -2.69169618940638, 1.19839281085285],
    a: [1, -1.69065929318241, 0.73248077421585],
  };
  let highpass = {
    b: [1, -2, 1],
    a: [1, -1.99004745483398, 0.99007225036621],
  };
  let kWeight = (samples) => {
    let biquad = (x, coef) => {
      let y = new Float64Array(x.length);
      let x1 = 0;
      let x2 = 0;
      let y1 = 0;
      let y2 = 0;
      for (let i = 0; i < x.length; i++) {
        let v = coef.b[0] * x[i] + coef.b[1] * x1 + coef.b[2] * x2 - coef.a[1] * y1 - coef.a[2] * y2;
        x2 = x1;
        x1 = x[i];
        y2 = y1;
        y1 = v;
        y[i] = v;
      }
      return y;
    };
    return biquad(biquad(samples, shelf), highpass);
  };
  let weighted = track.map(kWeight);
  let block = Math.round(0.4 * rate);
  let hop = Math.round(0.1 * rate);
  let powers = [];
  for (let start = 0; start + block <= weighted[0].length; start += hop) {
    let power = 0;
    for (let ch of weighted) {
      let sum = 0;
      for (let i = start; i < start + block; i++) {
        sum += ch[i] * ch[i];
      }
      power += sum / block;
    }
    powers.push(power);
  }
  let toLufs = (p) => -0.691 + 10 * Math.log10(p);
  let gated = powers.filter((p) => toLufs(p) > -70);
  if (!gated.length) {
    return -1 / 0;
  }
  let relativeGate = toLufs(gated.reduce((a, b) => a + b, 0) / gated.length) - 10;
  let kept = gated.filter((p) => toLufs(p) > relativeGate);
  return kept.length ? toLufs(kept.reduce((a, b) => a + b, 0) / kept.length) : -1 / 0;
}
