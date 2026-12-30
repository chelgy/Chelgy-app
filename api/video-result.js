// api/video-result.js — checks a video job and returns the finished link.
// If the job FAILED, it refunds the credits that were charged at start —
// exactly once, server-side, without trusting the browser.
//
// Jobs whose id starts with "g:" are Google (Veo) jobs and are polled at Google;
// everything else is polled at WaveSpeed.
//
// Env: WAVESPEED_API_KEY, GEMINI_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

import { checkResult, MESSAGES } from "./_lib/safety.js";

export const maxDuration = 120;

const SB_URL = (process.env.SUPABASE_URL || "").trim();
const SB_SVC = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

// Flip the job to refunded ONLY if it wasn't already; returns the job row if we
// were the one who flipped it (so the refund happens exactly once).
export async function claimRefund(id) {
  try {
    const r = await fetch(
      SB_URL + "/rest/v1/video_jobs?id=eq." + encodeURIComponent(id) + "&refunded=eq.false",
      {
        method: "PATCH",
        headers: { apikey: SB_SVC, Authorization: "Bearer " + SB_SVC, "Content-Type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({ refunded: true })
      }
    );
    const rows = await r.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch { return null; }
}
export async function addCredits(userId, amount, reason) {
  try {
    await fetch(SB_URL + "/rest/v1/rpc/add_credits", {
      method: "POST",
      headers: { apikey: SB_SVC, Authorization: "Bearer " + SB_SVC, "Content-Type": "application/json" },
      body: JSON.stringify({ p_user: userId, p_amount: amount, p_reason: reason })
    });
  } catch {}
}

// Watch the finished clip before handing it over. A clip that fails is refunded once and
// never shown. If neither reviewer can answer, the member's next poll simply asks again;
// after three tries the clip is withheld and refunded. Nothing is shown unchecked.
const verdicts = new Map();
export async function clipVerdict(id, src, opts) {
  const old = verdicts.get(id) || { tries: 0 };
  if (old.done) return old;
  const v = await checkResult(src, opts);
  const tries = old.tries + 1;
  const out = v.ok === false ? { done: true, ok: false, category: v.category }
    : v.ok === true ? { done: true, ok: true }
    : tries >= 3 || v.why === "size" ? { done: true, ok: false, category: "unchecked" } : { done: false, tries };
  if (out.category === "unchecked") console.log("[safety] clip withheld, could not be checked", id, v.why || "reviewer unreachable");
  if (verdicts.size > 500) verdicts.clear();
  verdicts.set(id, out);
  return out;
}
// The video editor is left alone: it works on the member's own footage, and nothing it makes
// (its transitions come through here) is checked or held back. The label is written by our
// server when the job starts, so it can't be claimed from the browser.
async function madeByEditor(id) {
  try {
    const r = await fetch(SB_URL + "/rest/v1/cost_log?select=tool&limit=1&id=eq." + encodeURIComponent(id), { headers: { apikey: SB_SVC, Authorization: "Bearer " + SB_SVC } });
    const rows = await r.json();
    return Array.isArray(rows) && !!rows[0] && rows[0].tool === "video_editor";
  } catch { return false; }
}
export async function rejectClip(id, v, res) {
  const job = await claimRefund(id);
  if (job && job.user_id && job.cost) await addCredits(job.user_id, job.cost, "refund:safety");
  return res.status(200).json({ status: "failed", output: null, error: v.category === "unchecked" ? "We couldn't run the safety check on this clip, so it wasn't released and your credits were refunded. Please try again." : MESSAGES.output, blocked: v.category !== "unchecked", category: v.category });
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const id = body.id;
    if (!id) return res.status(400).json({ error: "Missing id" });

    // ── Google (Veo) jobs ────────────────────────────────────────────────
    if (String(id).startsWith("g:")) {
      const opName = String(id).slice(2); // "models/veo-.../operations/abc123"
      const GKEY = (process.env.GEMINI_API_KEY || "").trim();
      const gr = await fetch("https://generativelanguage.googleapis.com/v1beta/" + opName, {
        headers: { "x-goog-api-key": GKEY }
      });
      const g = await gr.json();
      if (!gr.ok) {
        return res.status(gr.status).json({ error: (g && g.error && g.error.message) || "Video service error" });
      }

      if (!g.done) return res.status(200).json({ status: "processing", output: null });

      // Finished with an error → refund exactly once.
      if (g.error) {
        const job = await claimRefund(id);
        if (job && job.user_id && job.cost) await addCredits(job.user_id, job.cost, "refund:video-failed");
        return res.status(200).json({ status: "failed", output: null });
      }

      // Pull the video link out of the response.
      const resp = g.response || {};
      const samples =
        (resp.generateVideoResponse && resp.generateVideoResponse.generatedSamples) ||
        resp.generatedSamples || resp.videos || [];
      const first = Array.isArray(samples) ? samples[0] : null;
      let uri = first && ((first.video && first.video.uri) || first.uri || first.gcsUri);

      if (!uri) {
        const job = await claimRefund(id);
        if (job && job.user_id && job.cost) await addCredits(job.user_id, job.cost, "refund:video-failed");
        return res.status(200).json({ status: "failed", output: null });
      }

      // Google's file link needs the API key to download, so hand back a
      // proxied link the browser can fetch without exposing the key.
      const v = await clipVerdict(id, uri, { headers: { "x-goog-api-key": GKEY } });
      if (!v.done) return res.status(200).json({ status: "processing", output: null });
      if (!v.ok) return rejectClip(id, v, res);
      const out = "/api/video-file?u=" + encodeURIComponent(uri);
      return res.status(200).json({ status: "completed", output: out });
    }

    // ── WaveSpeed jobs ───────────────────────────────────────────────────
    const r = await fetch("https://api.wavespeed.ai/api/v3/predictions/" + id + "/result", {
      headers: { "Authorization": "Bearer " + process.env.WAVESPEED_API_KEY }
    });
    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: (data && data.message) || "Video service error" });

    const d = (data && data.data) || {};
    const status = d.status || "processing";

    // Auto-refund a failed job, exactly once
    if (status === "failed") {
      const job = await claimRefund(id);
      if (job && job.user_id && job.cost) {
        await addCredits(job.user_id, job.cost, "refund:video-failed");
      }
    }

    const output = (d.outputs && d.outputs[0]) || null;
    // Music jobs come through here too; checkResult passes audio straight away.
    if (status === "completed" && output && !(await madeByEditor(id))) {
      const v = await clipVerdict(id, output);
      if (!v.done) return res.status(200).json({ status: "processing", output: null });
      if (!v.ok) return rejectClip(id, v, res);
    }
    return res.status(200).json({ status, output });
  } catch (e) {
    return res.status(500).json({ error: "Server error" });
  }
}
