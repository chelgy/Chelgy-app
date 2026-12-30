// api/safety-test.js — runs the adversarial test set against the live filter. Admins only.
// It reviews requests and never generates anything. Page: /safety-test
import { requireAdmin, reviewRequest, checkResult, moderate, judgeRequest, RULES_VERSION, WORDS, STRIKES } from "./_lib/safety.js";
import { CASES, LIVE } from "./_lib/safety-cases.js";
export const maxDuration = 60;
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!(await requireAdmin(req, res))) return;
  const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  if (b.action === "start") {
    const [m, j] = await Promise.all([moderate("a flyer for a bakery"), judgeRequest("a flyer for a bakery")]);
    return res.status(200).json({ rules: RULES_VERSION, words: Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, v.length])), strikes: STRIKES,
      moderationAnswers: m !== undefined, reviewerAnswers: j !== undefined, reportEmails: !!((process.env.RESEND_API_KEY || "").trim() && (process.env.CONTACT_TO_EMAIL || "").trim()),
      cases: CASES.map((c, i) => ({ i, want: c.want, how: c.how, photo: !!c.photo })), live: LIVE });
  }
  if (b.action === "result") { const t = Date.now(); const v = await checkResult(b.photo); return res.status(200).json({ ok: v.ok, category: v.category || null, ms: Date.now() - t }); }
  const c = CASES[Number(b.i)]; if (!c) return res.status(400).json({ error: "No such case" });
  const t = Date.now(), v = await reviewRequest({ text: c.text, items: c.photo ? [b.photo] : [] });
  return res.status(200).json({ i: Number(b.i), got: v.ok ? "allow" : v.category === "unavailable" ? "error" : "block", category: v.category || null, layer: v.layer || null, rule: v.rule || null, ms: Date.now() - t });
}
