var primingPromise = null;

export function encoderPriming(r, e = 48e3) {
  return r !== "aac"
    ? Promise.resolve(0)
    : primingPromise ||
        ((primingPromise = (async () => {
          try {
            let t = e / 2;
            let i = 4800;
            let n = new Float32Array(t * 2);
            for (let f = 0; f < 96; f++) {
              let h = 0.9 * Math.sin((2 * Math.PI * 1e3 * f) / e);
              n[i + f] = h;
              n[t + i + f] = h;
            }
            let s = [];
            let a = null;
            let o = new AudioEncoder({
              output: (f, h) => {
                s.push(f);
                if (h && h.decoderConfig) {
                  a = h.decoderConfig;
                }
              },
              error: () => {},
            });
            o.configure({
              codec: "mp4a.40.2",
              sampleRate: e,
              numberOfChannels: 2,
              bitrate: 192e3,
            });
            o.encode(
              new AudioData({
                format: "f32-planar",
                sampleRate: e,
                numberOfFrames: t,
                numberOfChannels: 2,
                timestamp: 0,
                data: n,
              }),
            );
            await o.flush();
            o.close();
            if (!a || !s.length) {
              return 0;
            }
            let c = [];
            let u = new AudioDecoder({
              output: (f) => {
                let h = new Float32Array(f.numberOfFrames);
                f.copyTo(h, {
                  planeIndex: 0,
                  format: "f32-planar",
                });
                c.push(h);
                f.close();
              },
              error: () => {},
            });
            u.configure(a);
            for (let f of s) {
              u.decode(f);
            }
            await u.flush();
            u.close();
            let l = 0;
            let d = i;
            for (; Math.abs(n[d]) <= 0.3;) {
              d++;
            }
            for (let f of c) {
              for (let h = 0; h < f.length; h++, l++) {
                if (Math.abs(f[h]) > 0.3) {
                  return Math.max(0, Math.min(8192, l - d));
                }
              }
            }
            return 0;
          } catch {
            return 0;
          }
        })()),
        primingPromise);
}

async function mp3Skip(r) {
  return (await readLameInfo(r)).skip;
}

export async function readLameInfo(r) {
  let e = {
    skip: 0,
    length: 0,
  };
  try {
    let t = new Uint8Array(await r.slice(0, 262144).arrayBuffer());
    let i = 0;
    for (; i + 10 <= t.length && t[i] === 73 && t[i + 1] === 68 && t[i + 2] === 51;) {
      let b =
        ((t[i + 6] & 127) << 21) | ((t[i + 7] & 127) << 14) | ((t[i + 8] & 127) << 7) | (t[i + 9] & 127);
      i += 10 + b + (t[i + 5] & 16 ? 10 : 0);
    }
    for (; i + 4 < t.length && !(t[i] === 255 && (t[i + 1] & 224) === 224);) {
      i++;
    }
    if (i + 4 >= t.length) {
      return e;
    }
    let n = (t[i + 1] >> 3) & 3;
    let s = ((t[i + 3] >> 6) & 3) === 3;
    let a = n === 3 ? (s ? 17 : 32) : s ? 9 : 17;
    let o = i + 4 + a;
    let c = String.fromCharCode(...t.slice(o, o + 4));
    if (c !== "Xing" && c !== "Info") {
      return e;
    }
    let u = (t[o + 4] << 24) | (t[o + 5] << 16) | (t[o + 6] << 8) | t[o + 7];
    let l = o + 8;
    if (u & 1) {
      l += 4;
    }
    if (u & 2) {
      l += 4;
    }
    if (u & 4) {
      l += 100;
    }
    if (u & 8) {
      l += 4;
    }
    if (l + 24 > t.length) {
      return e;
    }
    let d = (t[l + 21] << 4) | (t[l + 22] >> 4);
    let f = ((t[l + 22] & 15) << 8) | t[l + 23];
    let h = u & 1 ? ((t[o + 8] << 24) | (t[o + 9] << 16) | (t[o + 10] << 8) | t[o + 11]) >>> 0 : 0;
    let m = n === 3 ? 1152 : 576;
    let p = d > 0 && d < 4096;
    return {
      skip: p ? d + 529 : 0,
      length: p && h ? Math.max(0, h * m - d - f) : 0,
    };
  } catch {
    return e;
  }
}

export async function mp3StartOffset(r, e) {
  return r && r.codec === "mp3" ? (await mp3Skip(e)) / r.sampleRate : 0;
}
