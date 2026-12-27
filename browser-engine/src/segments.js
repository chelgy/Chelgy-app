// Cutting a render into short segments.
//
// Each segment gets its own graphics context and video encoder, which are thrown away when
// it ends. Nothing on the GPU lives longer than about a minute, however long the video is,
// and if the browser takes the GPU away only that segment is drawn again.

const KEY_SECONDS = 2;              // the engine has always put a keyframe every 2 seconds
const MAX_SECONDS = 60;
const MIN_SECONDS = 10;
const MAX_BYTES = 90 * 1024 * 1024; // encoded video held in memory while a segment is unproven

export function segmentLength(fps, bitrate) {
  const seconds = Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, (MAX_BYTES * 8) / bitrate));
  return Math.floor(seconds / KEY_SECONDS) * KEY_SECONDS * fps;
}

// [{ from, to }] in output frames. Starts always fall on a keyframe.
export function planSegments(totalFrames, length) {
  const out = [];
  for (let from = 0; from < totalFrames; from += length) out.push({ from, to: Math.min(totalFrames, from + length) });
  // A last segment of a second or two isn't worth its own context.
  if (out.length > 1 && out.at(-1).to - out.at(-1).from < length / 6) { const last = out.pop(); out.at(-1).to = last.to; }
  return out;
}
