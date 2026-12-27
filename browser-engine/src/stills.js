var TITLE_WIDTH = 0.86;

var TITLE_MAX_LINES = 3;

var TITLE_DEFAULT_EM = 0.95;

export function layoutTitle(r, e, t) {
  let i = String(r || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!i.length) {
    return {
      lines: [""],
      size: Math.round(e * 0.14),
    };
  }
  let n = null;
  for (let s = 1; s <= TITLE_MAX_LINES && !(s > i.length); s++) {
    let a = Math.ceil(i.length / s);
    let o = [];
    for (let d = 0; d < i.length; d += a) {
      o.push(i.slice(d, d + a).join(" "));
    }
    let c = o.reduce((d, f) => Math.max(d, f.length), 0);
    let u = t > 0 ? t : TITLE_DEFAULT_EM;
    let l = Math.min(Math.round(e * 0.14), Math.floor((e * TITLE_WIDTH) / (c * u)));
    if (!n || l > n.size) {
      n = {
        lines: o,
        size: l,
      };
    }
    if (l >= Math.round(e * 0.11)) {
      break;
    }
  }
  n.size = Math.max(n.size, Math.round(e * 0.045));
  return n;
}

export function stillZoom(r, e, t) {
  let i = e / Math.max(1, t);
  return r === "push" ? 1 + 0.12 * i : r === "pull" ? 1 + 0.12 * (1 - i) : 1;
}
