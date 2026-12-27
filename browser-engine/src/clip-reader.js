// Reading pictures out of the footage: which moment each output frame shows, and decoding it.
import { EncodedPacketSink, VideoSampleSink } from "mediabunny";

// Where in the clip (seconds from its start) output frame `i` comes from.
export function sourceTimeAt(i, fps, frames, speed) {
  let n = (i + 0.5) / fps;
  if (!speed) return n;
  let clampSpeed = (v) => Math.max(0.1, Math.min(4, Number(v) || 1));
  if (speed.speed) return n * clampSpeed(speed.speed);
  let from = clampSpeed(speed.from);
  let to = clampSpeed(speed.to);
  let seconds = Math.max(0.05, frames / fps);
  let accel = (to - from) / seconds;
  return from * n + 0.5 * accel * n * n;
}

var timeoutAfter = (r) => new Promise((e) => setTimeout(() => e("timeout"), r));

export var withTimeout = (r, e) => Promise.race([r, timeoutAfter(e)]);

export async function findStartSlot(source, startTime, fps, speed) {
  try {
    let sink = source.pSink || (source.pSink = new EncodedPacketSink(source.v));
    let packet = await sink.getPacket(startTime + 1e-6, {
      metadataOnly: true,
    });
    let wait = 0;
    if (packet && Math.abs(packet.timestamp - startTime) > 1e-6) {
      let duration = Math.max(packet.duration || 0, 0.004166666666666667);
      let next = await sink.getPacket(packet.timestamp + duration + 1e-6, {
        metadataOnly: true,
      });
      if (!next || next.timestamp <= packet.timestamp) {
        return 0;
      }
      wait = next.timestamp - startTime;
    }
    if (speed) {
      let clampSpeed = (v) => Math.max(0.1, Math.min(4, Number(v) || 1));
      if (speed.speed) {
        wait = wait / clampSpeed(speed.speed);
      } else {
        let from = clampSpeed(speed.from);
        let to = clampSpeed(speed.to);
        if (Math.abs(to - from) < 0.001) {
          wait = wait / from;
        } else {
          let accel = (to - from) / Math.max(0.05, speed.__outDur);
          wait = (-from + Math.sqrt(from * from + 2 * accel * wait)) / accel;
        }
      }
    }
    return Math.max(0, Math.round(wait * fps + 1e-9));
  } catch {
    return 0;
  }
}

export async function* framesAt(source, times, stats) {
  let endTime = times[times.length - 1] + 1;
  let iterator = null;
  let current = null;
  let next = null;
  let ended = false;
  let open = (from) => {
    iterator = source.vSink.samples(Math.max(0, from), endTime)[Symbol.asyncIterator]();
    ended = false;
  };
  let pull = async () => {
    if (ended) {
      return null;
    }
    let began = performance.now();
    let result = await withTimeout(iterator.next(), 8e3);
    stats.decodeMs += performance.now() - began;
    return result === "timeout" ? "stall" : result.done ? ((ended = true), null) : result.value;
  };
  try {
  open(times[0]);
  next = await pull();
  for (let i = 0; i < times.length; i++) {
    let time = times[i];
    let retries = 0;
    for (; next === "stall" && retries++ < 3;) {
      stats.stalls++;
      try {
        iterator.return();
      } catch {}
      source.vSink = new VideoSampleSink(source.v);
      open(time);
      next = await pull();
    }
    for (
      next === "stall" && (next = null);
      next &&
      next.timestamp <= time &&
      (current && current.close(), (current = next), (next = await pull()), next !== "stall");
    ) {}
    if (!current && next && next !== "stall") {
      current = next;
      next = await pull();
    }
    if (!current) {
      stats.nulls++;
      yield null;
      continue;
    }
    if (ended && !next && time - current.timestamp > 0.25) {
      stats.pastEnd = true;
    }
    yield current.clone();
  }
  } finally {
    // Runs when the caller stops early too. It used not to, and a double-exposure shot then
    // left decoded frames and an open decoder behind.
    if (current) current.close();
    if (next && next !== "stall") next.close();
    try { iterator.return().catch(() => {}); } catch {}
  }
}

export async function describeSource(r, e) {
  try {
    let t = await r.computePacketStats(120);
    return {
      codec: await r.getCodecParameterString(),
      width: r.displayWidth,
      height: r.displayHeight,
      rotation: r.rotation,
      fps: +(t.averagePacketRate || 0).toFixed(2),
      hdr: await r.hasHighDynamicRange(),
      colorSpace: await r.getColorSpace(),
      sizeMB: e && e.size ? +(e.size / 1048576).toFixed(1) : null,
    };
  } catch (t) {
    return {
      error: String((t && t.message) || t),
    };
  }
}

