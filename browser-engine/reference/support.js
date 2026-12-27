var SUPPORTED_STYLES = [
  "talkinghead",
  "vlog",
  "tutorial",
  "cinematic",
  "process",
  "showcase",
  "fashion",
  "musicvideo",
  "musicvideofx",
  "faceless",
];

var SUPPORTED_FX = [
  "motionBlur",
  "rgbShift",
  "roll",
  "zoomBlur",
  "flash",
  "drain",
  "ghost",
  "glitch",
  "dub",
  "whip",
  "burn",
];

export function checkSupport(r, e) {
  if (!SUPPORTED_STYLES.includes(String(r.style || "talkinghead"))) {
    return {
      ok: false,
      why: "style " + r.style,
    };
  }
  if (r.narration) {
    return {
      ok: false,
      why: "narration",
    };
  }
  if ((r.sfx || []).length || r.ambience) {
    return {
      ok: false,
      why: "sound effects",
    };
  }
  for (let { spec: t } of e) {
    let i = t.fx || {};
    let n = Object.keys(i).filter((s) => !SUPPORTED_FX.includes(s));
    if (n.length) {
      return {
        ok: false,
        why: "effects " + n.join(","),
      };
    }
  }
  return {
    ok: true,
  };
}
