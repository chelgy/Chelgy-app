// api/community.js — everything a member can put in front of other members, plus reports.
//
//   { action:"post",   title, body, category, audience }
//   { action:"reply",  postId, body }
//   { action:"report", kind:"post"|"reply"|"ai", postId, commentId, author, reason, details, tool, prompt }
//
// Posts and replies are filtered here, before they are saved, so nothing that breaks the
// rules is ever visible to another member. The write itself is made with the member's own
// login, so the database's own rules still apply on top.

import { checkWords, moderate, whoIs, tokenOf, accountBlock, recordStrike, emailTeam, MESSAGES } from "./_lib/safety.js";

export const maxDuration = 30;

const SB = (process.env.SUPABASE_URL || "").trim();
const ANON = (process.env.SUPABASE_ANON_KEY || "").trim();
const SVC = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const CATS = ["wins", "questions", "working", "ai", "memes", "intros", "life"];
const RULE = "This wasn't posted: it breaks our community guidelines (no sexual content, hate, harassment, threats or graphic violence). Please reword it.";

const svc = (path, o = {}) => fetch(SB + "/rest/v1/" + path, { ...o, headers: { apikey: SVC, Authorization: "Bearer " + SVC, "Content-Type": "application/json", ...(o.headers || {}) } });
const clean = (v, n) => String(v || "").trim().slice(0, n);

// Community text gets both: the word list and the moderation model. If the model can't be
// reached the post waits rather than going up unchecked.
async function review(text) {
  const w = checkWords(text); if (w) return w;
  const m = await moderate(text);
  return m === undefined ? { category: "unavailable" } : m;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const token = tokenOf(req), u = await whoIs(token);
    if (!u) return res.status(401).json({ error: "Please log in again." });

    if (body.action === "report") {
      const kind = ["post", "reply", "ai"].includes(body.kind) ? body.kind : "ai";
      const reason = clean(body.reason, 80), details = clean(body.details, 500);
      if (!reason) return res.status(400).json({ error: "Please choose a reason." });
      const mr = await svc("members?select=name&user_id=eq." + u.id).then((r) => r.json()).catch(() => []);
      const name = (Array.isArray(mr) && mr[0] && mr[0].name) || "Member";
      const row = {
        reporter_id: u.id, reporter_name: name,
        post_id: Number(body.postId) || null, comment_id: Number(body.commentId) || null,
        target_author: kind === "ai" ? "AI result (" + clean(body.tool, 40) + ")" : clean(body.author, 80),
        reason: (reason + (details ? ": " + details : "")).slice(0, 600),
        snippet: clean(kind === "ai" ? body.prompt : body.snippet, 300)
      };
      const r = await svc("forum_reports", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) });
      const rows = await r.json().catch(() => null);
      if (!r.ok) { console.error("[report]", r.status, JSON.stringify(rows).slice(0, 300)); return res.status(502).json({ error: "Your report didn't go through. Please try again, or email chelgyapp@gmail.com." }); }
      const id = Array.isArray(rows) && rows[0] && rows[0].id;
      await emailTeam("Chelgy report: " + reason, ["What: " + (kind === "ai" ? row.target_author : kind + " by " + (row.target_author || "unknown")), "Reason: " + row.reason, "Content: " + (row.snippet || "(none)"), "Reported by: " + name + " " + (u.email || ""), "Open Admin, then Reports, to act on it. Aim for within 24 hours."]);
      return res.status(200).json({ ok: true, id: id || null });
    }

    const held = accountBlock(u);
    if (held) return res.status(403).json({ error: MESSAGES[held], blocked: true });
    const mrows = await svc("members?select=name,muted&user_id=eq." + u.id).then((r) => r.json()).catch(() => []);
    const me = (Array.isArray(mrows) && mrows[0]) || {};
    if (me.muted) return res.status(403).json({ error: "You've been muted by an admin, so you can't post or comment right now." });

    const text = body.action === "post" ? clean(body.title, 200) + "\n" + clean(body.body, 8000) : clean(body.body, 4000);
    if (!text.trim()) return res.status(400).json({ error: "Write something first." });
    const v = await review(text + "\n" + (me.name || ""));
    if (v) {
      if (v.category === "unavailable") return res.status(503).json({ error: "We couldn't check your post just now, so it wasn't published. Please try again in a minute." });
      await recordStrike(u, v, "community");
      return res.status(400).json({ error: RULE, blocked: true, category: v.category });
    }

    const mine = { apikey: ANON, Authorization: "Bearer " + token, "Content-Type": "application/json" };
    if (body.action === "post") {
      const r = await fetch(SB + "/rest/v1/forum_posts", { method: "POST", headers: { ...mine, Prefer: "return=representation" },
        body: JSON.stringify({ user_id: u.id, author_name: me.name || clean(body.author, 60) || "Member", category: CATS.includes(body.category) ? body.category : "questions", title: clean(body.title, 200), body: clean(body.body, 8000), audience: body.audience === "marketer" ? "marketer" : "consumer" }) });
      const rows = await r.json().catch(() => null);
      if (!r.ok) return res.status(502).json({ error: "Couldn't post that. Please try again." });
      return res.status(200).json({ ok: true, post: Array.isArray(rows) ? rows[0] : rows });
    }
    if (body.action === "reply") {
      const r = await fetch(SB + "/rest/v1/rpc/add_comment", { method: "POST", headers: mine, body: JSON.stringify({ p_post: Number(body.postId), p_body: clean(body.body, 4000) }) });
      if (!r.ok) return res.status(502).json({ error: "Couldn't post that reply. Please try again." });
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    return res.status(500).json({ error: "Server error: " + (e && e.message ? e.message : "unknown") });
  }
}
