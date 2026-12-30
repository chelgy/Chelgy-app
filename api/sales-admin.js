// api/sales-admin.js — admin-only view of every sales rep's closed deals.
// Reps write their own deals into sales_deals (RLS: each rep sees only their own).
// This endpoint reads them all with the service role, gated by the caller being signed in as an admin.
// (their own login, members.is_admin).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

import { requireAdmin } from "./_lib/safety.js";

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
      const r = await fetch(SB_URL + "/rest/v1/sales_deals?select=*&order=closed_at.desc&limit=500", { headers: H });
      const rows = await r.json();
      return res.status(200).json({ deals: Array.isArray(rows) ? rows : [] });
    }

    if (body.action === "leads") {
      const r = await fetch(SB_URL + "/rest/v1/sales_leads?select=*&order=created_at.desc&limit=1000", { headers: H });
      const rows = await r.json();
      return res.status(200).json({ leads: Array.isArray(rows) ? rows : [] });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    return res.status(500).json({ error: "Server error: " + (e && e.message ? e.message : "unknown") });
  }
}
