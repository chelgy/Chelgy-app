// Chelgy back room — lets ONLY the admin read help requests (keeps user emails private).
// Set in Vercel:
//   SUPABASE_SERVICE_KEY = your Supabase service_role key (Settings -> API)
import { requireAdmin } from "./_lib/safety.js";

const SUPABASE_URL = "https://yuzvpmxbtjpqtapborhr.supabase.co";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  try {
    if (!(await requireAdmin(req, res))) return;
    const svc = (process.env.SUPABASE_SERVICE_KEY || "").trim();
    if (!svc) return res.status(500).json({ error: "Help reader not configured." });

    const r = await fetch(SUPABASE_URL + "/rest/v1/help_requests?order=created_at.desc", {
      headers: { "apikey": svc, "Authorization": "Bearer " + svc }
    });
    const data = await r.json().catch(() => []);
    if (!r.ok) return res.status(r.status).json({ error: "Could not load help requests." });
    return res.status(200).json({ requests: Array.isArray(data) ? data : [] });
  } catch (e) {
    return res.status(500).json({ error: "Server error" });
  }
}
