// Draws part of one shot of a faceless video: a picture that drifts in or out, its title,
// and the captions.
import { layoutTitle, stillZoom } from "./stills.js";

export async function drawStillShot(r, session, { idx, spec, first }, lo, hi) {
  const { assets, captions, fps, W, H } = r, { pipe } = session, began = performance.now();
  let picture = null;
  for (let attempt = 0; attempt < 3 && !picture; attempt++) try { picture = await createImageBitmap(await r.getBlob(spec.url)); } catch {}
  if (!picture) throw new Error("Couldn't load picture " + (idx + 1));
  try {
    pipe.setLut(null); pipe.setBroll(null); captions.setTrack(spec.ass || null);
    const canvas = (r.stillCanvas ||= new OffscreenCanvas(W, H)), ctx = (r.stillCtx ||= canvas.getContext("2d"));
    const title = spec.title && spec.title.text ? await titleFor(r, ctx, spec.title) : null;
    const paint = (i) => {
      const zoom = Math.max(W / picture.width, H / picture.height) * stillZoom(spec.move, i, spec.frames);
      const w = picture.width * zoom, h = picture.height * zoom, t = i / fps;
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
      ctx.drawImage(picture, (W - w) / 2, (H - h) / 2, w, h);
      if (!title || t < title.from || t >= title.to) return;
      ctx.font = title.size + "px " + title.family; ctx.textAlign = "center"; ctx.textBaseline = "top";
      const shadow = Math.max(2, Math.round((3 * W) / 720));
      title.lines.forEach((line, row) => {
        const y = title.top + row * title.lineH;
        ctx.fillStyle = "rgba(0,0,0,0.55)"; ctx.fillText(line, W / 2 + shadow, y + shadow);
        ctx.fillStyle = "#fff"; ctx.fillText(line, W / 2, y);
      });
    };
    await r.ready(session, async () => { paint(0); return { frame: { toVideoFrame: () => new VideoFrame(canvas, { timestamp: 0 }) }, rotate: 0, done() {} }; });
    for (let i = lo; i < hi; i++) {
      paint(i);
      const caption = captions.render(i / fps);
      if (caption.changed) pipe.setCaptions(caption.rgba);
      pipe.draw(canvas, 0);
      await r.emit(session, first + i);
    }
  } finally { picture.close(); }
  return { idx, frames: hi - lo, ms: Math.round(performance.now() - began), nulls: 0, still: true };
}

async function titleFor({ assets, W, H }, ctx, title) {
  const family = await assets.titleFont(title.font);
  if (!family) return null;
  const text = String(title.text);
  ctx.font = "100px " + family;
  const measured = ctx.measureText(text).width, em = measured > 0 && text.length ? measured / (text.length * 100) : 0;
  const { lines, size } = layoutTitle(text, W, em), lineH = Math.round(size * 1.18);
  return { family, lines, size, lineH, top: Math.round((H - lines.length * lineH) / 2), from: Math.max(0, Number(title.from) || 0), to: Number(title.to) || 0 };
}
