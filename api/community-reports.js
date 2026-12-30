// api/community-reports.js — admin-only view of forum reports.
// Members file reports straight into the forum_reports table (RLS: insert-only).
// This endpoint reads/resolves them with the service role, gated by the caller being signed in as an admin.
// (their own login, members.is_admin).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

import { requireAdmin, setSafety } from "./_lib/safety.js";

const SB_URL  = (process.env.SUPABASE_URL || "").trim();
const SB_SVC  = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    if (!(await requireAdmin(req, res))) return;
    if (!SB_URL || !SB_SVC) return res.status(500).json({ error: "Server is not configured." });

    const H = { apikey: SB_SVC, Authorization: "Bearer " + SB_SVC, "Content-Type": "application/json" };

    if (body.action === "list") {
      const r = await fetch(SB_URL + "/rest/v1/forum_reports?resolved=eq.false&order=created_at.desc&limit=200", { headers: H });
      const rows = await r.json();
      return res.status(200).json({ reports: Array.isArray(rows) ? rows : [] });
    }

    if (body.action === "resolve") {
      if (!body.id) return res.status(400).json({ error: "Missing id." });
      await fetch(SB_URL + "/rest/v1/forum_reports?id=eq." + encodeURIComponent(body.id), {
        method: "PATCH",
        headers: { ...H, Prefer: "return=minimal" },
        body: JSON.stringify({ resolved: true })
      });
      return res.status(200).json({ ok: true });
    }

    // Act on the PERSON behind a reported post or reply.
    //   suspend: no AI tools and no community for 7 days. ban: can't sign in at all. restore: undo either.
    if (["suspend", "ban", "restore"].includes(body.action)) {
      let uid = /^[0-9a-f-]{36}$/i.test(String(body.userId || "")) ? body.userId : null;
      const from = body.post_id ? "forum_posts?select=user_id&id=eq." + Number(body.post_id) : body.comment_id ? "forum_comments?select=user_id&id=eq." + Number(body.comment_id) : null;
      if (!uid && from) { const rows = await fetch(SB_URL + "/rest/v1/" + from, { headers: H }).then((r) => r.json()).catch(() => []); uid = Array.isArray(rows) && rows[0] && rows[0].user_id; }
      if (!uid) return res.status(404).json({ error: "Couldn't find that member. The post may already be deleted; use the Members list instead." });
      const ok = body.action === "suspend" ? await setSafety(uid, { pausedUntil: new Date(Date.now() + 7 * 864e5).toISOString(), byAdmin: true, strikes: [] })
        : body.action === "ban" ? await setSafety(uid, { suspended: true, byAdmin: true, strikes: [] }, { ban_duration: "876000h" })
        : await setSafety(uid, { strikes: [] , suspended: false, pausedUntil: null }, { ban_duration: "none" });
      if (!ok) return res.status(502).json({ error: "That didn't save. Please try again." });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    return res.status(500).json({ error: "Server error: " + (e && e.message ? e.message : "unknown") });
  }
}
