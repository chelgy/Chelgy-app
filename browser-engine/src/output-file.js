// Where the finished video goes while it is being made.
//
// On disk by default (the browser's private file area), so a long video never has to fit in
// memory. If the browser has no such area, or not enough room, it falls back to memory.
import { BufferTarget, StreamTarget } from "mediabunny";

export const RENDER_DIR = "chelgy-renders";
const STALE_MS = 24 * 3600 * 1000;

export async function openOutputFile({ toDisk, expectedBytes }) {
  if (toDisk) {
    try { return await openOnDisk(expectedBytes); }
    catch (e) { console.warn("[engine] writing to memory instead of disk: " + ((e && e.message) || e)); }
  }
  const target = new BufferTarget();
  return { kind: "memory", target, result: () => ({ bytes: target.buffer }), discard: async () => {} };
}

async function openOnDisk(expectedBytes) {
  const { quota = 0, usage = 0 } = (await navigator.storage.estimate().catch(() => null)) || {};
  if (quota && quota - usage < expectedBytes * 1.2) throw new Error("not enough free space");
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(RENDER_DIR, { create: true });
  await sweep(dir);
  const name = Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ".mp4";
  const file = await dir.getFileHandle(name, { create: true });
  const handle = await file.createSyncAccessHandle();
  let size = 0, open = true;
  const close = () => { if (open) { open = false; handle.flush(); handle.close(); } };
  const target = new StreamTarget(new WritableStream({
    write({ data, position }) {
      const wrote = handle.write(data, { at: position });
      if (wrote !== data.byteLength) throw new Error("This device ran out of storage space.");
      size = Math.max(size, position + data.byteLength);
    },
    close,
    abort: close,
  }), { chunked: true, chunkSize: 4 * 1024 * 1024 });
  return {
    kind: "disk", target,
    result: () => ({ savedFile: { dir: RENDER_DIR, name, size } }),
    discard: async () => { try { close(); await dir.removeEntry(name); } catch {} },
  };
}

// Files left by a tab that was closed mid-render.
async function sweep(dir) {
  try {
    for await (const name of dir.keys()) if (Date.now() - (parseInt(name, 10) || 0) > STALE_MS) await dir.removeEntry(name).catch(() => {});
  } catch {}
}
