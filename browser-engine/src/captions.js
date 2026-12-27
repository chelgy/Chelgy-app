import createAssModule from "jassub/dist/wasm/jassub-worker.js";

var assModule = null;

export var CaptionRenderer = class r {
  static async create({ width: e, height: t, fonts: i, defaultFont: n = "Inter", wasmUrl: s }) {
    if (!assModule) {
      assModule = await createAssModule({
        __url: s,
        __out: () => {},
      });
    }
    let a = new r();
    a.W = e;
    a.H = t;
    a.ass = new assModule.JASSUB(e, t, String(n).toLowerCase());
    for (let o of i) {
      let c = new Uint8Array(o);
      let u = assModule._malloc(c.byteLength);
      self.HEAPU8RAW.set(c, u);
      a.ass.addFont("font-" + Math.random().toString(36).slice(2), u, c.byteLength);
    }
    a.ass.reloadFonts();
    a.ass.resizeCanvas(e, t, e, t);
    a.buf = new Uint8ClampedArray(e * t * 4);
    a.hasTrack = false;
    return a;
  }
  setTrack(e) {
    if (this.hasTrack) {
      this.ass.removeTrack();
      this.hasTrack = false;
    }
    if (e) {
      this.ass.createTrackMem(e);
      this.hasTrack = true;
    }
    this.lastEmpty = true;
    this.forceNext = true;
  }
  render(e) {
    if (!this.hasTrack) {
      return {
        changed: this.lastEmpty ? false : (this.lastEmpty = true),
        rgba: null,
      };
    }
    let t = this.ass.rawRender(e, this.forceNext ? 1 : 0);
    this.forceNext = false;
    if (t == null) {
      return {
        changed: false,
        rgba: this.lastEmpty ? null : this.buf,
      };
    }
    let i = this.W;
    let n = this.H;
    let s = this.buf;
    let a = self.HEAPU8RAW;
    s.fill(0);
    let o = false;
    for (let c of t) {
      if (c.w <= 0 || c.h <= 0) {
        continue;
      }
      o = true;
      let u = (c.color >>> 24) & 255;
      let l = (c.color >>> 16) & 255;
      let d = (c.color >>> 8) & 255;
      let f = 255 - (c.color & 255);
      for (let h = 0; h < c.h; h++) {
        let m = c.dst_y + h;
        if (m < 0 || m >= n) {
          continue;
        }
        let p = c.bitmap + h * c.stride;
        for (let b = 0; b < c.w; b++) {
          let y = a[p + b];
          if (!y) {
            continue;
          }
          let S = c.dst_x + b;
          if (S < 0 || S >= i) {
            continue;
          }
          let _ = (y * f) / 65025;
          let T = (m * i + S) * 4;
          let x = s[T + 3] / 255;
          let E = _ + x * (1 - _);
          if (E <= 0) {
            continue;
          }
          let C = x * (1 - _);
          s[T] = (u * _ + s[T] * C) / E;
          s[T + 1] = (l * _ + s[T + 1] * C) / E;
          s[T + 2] = (d * _ + s[T + 2] * C) / E;
          s[T + 3] = E * 255;
        }
      }
    }
    this.lastEmpty = !o;
    return {
      changed: true,
      rgba: o ? s : null,
    };
  }
};
