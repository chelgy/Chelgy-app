// src/safetyGate.js — three things every AI tool needs, in one place, so no tool can miss one:
//
//   1. Before the first AI request ever leaves the device: say what is shared and with whom,
//      and ask. Nothing is sent until the member taps Allow.
//   2. When a request is blocked: show the same clear message, whichever tool it came from.
//   3. openReport(): the reporting form, for community posts, replies and AI results.
//
// It works by wrapping window.fetch once, so tools that don't exist yet are covered too.

const OK_KEY = "chelgy_ai_sharing_ok_v1";
const AI = /^\/api\/(claude|image|openai-image|gift-image|video|video-edit|omni|omni-edit|voice|sfx|song-(?:beat|suno|lyrics|inspo|master)|studio-(?:transition|commercial|commercial-render|showcase|script|music|plan|edl|render|transcribe|shorts|thumbnail|song|proxy|storyboard|join)|faceless-plan|fakeit-[a-z]+|musicvideo-(?:classify|render)|podcast-(?:pitch|search)|press-(?:pitch|find)|extract-leads|generator-train|voice-train)$/;
const RESULTS = /^\/api\/(video-result|omni-result)$/;

let last = null;            // the last thing a member asked an AI tool for, so a report can include it
let asking = null, declinedAt = 0;

const font = "Jost,Helvetica,Arial,sans-serif";
function el(tag, css, text) { const e = document.createElement(tag); e.style.cssText = css || ""; if (text != null) e.textContent = text; return e; }
function button(text, dark) {
  const b = el("button", "width:100%;min-height:46px;margin-top:10px;padding:12px;font:700 13px " + font + ";letter-spacing:.06em;cursor:pointer;border-radius:0;" +
    (dark ? "background:#111;color:#fff;border:1px solid #111;" : "background:#fff;color:#111;border:1px solid #cfcac0;"), text);
  b.type = "button"; return b;
}
function sheet(title, id) {
  const old = document.getElementById(id); if (old) old.remove();
  const back = el("div", "position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:max(20px,env(safe-area-inset-top)) 18px max(20px,env(safe-area-inset-bottom));box-sizing:border-box;");
  back.id = id;
  const card = el("div", "background:#fff;color:#1a1a1a;width:100%;max-width:440px;max-height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:24px 22px;box-sizing:border-box;font:400 15px/1.55 " + font + ";");
  card.setAttribute("role", "dialog"); card.setAttribute("aria-modal", "true"); card.setAttribute("aria-label", title);
  card.appendChild(el("h2", "font:400 21px/1.25 Outfit," + font + ";margin:0 0 12px;color:#111;", title));
  back.appendChild(card); document.body.appendChild(back);
  return { back, card, close: () => back.remove() };
}
const para = (card, text, css) => { const p = el("p", "margin:0 0 12px;color:#333;" + (css || ""), text); card.appendChild(p); return p; };

// ── 1. Permission ────────────────────────────────────────────────────────────
let allowedNow = false;
export function aiSharingAllowed() { if (allowedNow) return true; try { return localStorage.getItem(OK_KEY) === "yes"; } catch { return false; } }
export function askAiSharing() {
  if (aiSharingAllowed()) return Promise.resolve(true);
  if (asking) return asking;
  asking = new Promise((done) => {
    const { card, close } = sheet("Before you use AI tools", "chelgy-ai-ok");
    para(card, "Chelgy's AI tools are run by other companies. To make something for you, we send them what you give the tool:");
    const ul = el("ul", "margin:0 0 12px;padding-left:20px;color:#333;");
    ["The words you type, and business details from your profile", "Photos, videos and voice recordings you choose, which may show your face or voice"].forEach((t) => ul.appendChild(el("li", "margin:0 0 5px;", t)));
    card.appendChild(ul);
    para(card, "Who receives it: Google, OpenAI, Anthropic, ElevenLabs, WaveSpeed, Deepgram, and Unifically (Suno music). Each request goes only to the companies that tool needs, to create your result and check that it's safe.");
    const p = para(card, "Nothing is sent unless you allow it. ", "font-size:14px;");
    const a = el("a", "color:#111;text-decoration:underline;", "Privacy Policy"); a.href = "https://chelgy.app/privacy"; a.target = "_blank"; a.rel = "noopener noreferrer"; p.appendChild(a);
    const yes = button("Allow and continue", true), no = button("Don't allow", false);
    yes.onclick = () => { allowedNow = true; try { localStorage.setItem(OK_KEY, "yes"); } catch {} close(); asking = null; done(true); };
    no.onclick = () => { declinedAt = Date.now(); close(); asking = null; done(false); };
    card.append(yes, no); yes.focus();
  });
  return asking;
}

// ── 2. The block message ─────────────────────────────────────────────────────
export function showBlocked(message) {
  const { card, close } = sheet("Blocked by our safety filter", "chelgy-blocked");
  para(card, String(message || "").replace(/^Blocked by our safety filter:\s*/i, "").replace(/^./, (c) => c.toUpperCase()));
  para(card, "Think this is a mistake? Email chelgyapp@gmail.com.", "font-size:14px;color:#666;");
  const ok = button("OK", true); ok.onclick = close; card.appendChild(ok); ok.focus();
}

// ── 3. Reporting ─────────────────────────────────────────────────────────────
const REASONS = ["Sexual or nude content", "Uses a real person without permission", "Involves someone under 18", "Hate or harassment", "Violence or self-harm", "Spam or scam", "Something else"];
// what = { kind:"post"|"reply"|"ai", postId, commentId, author, snippet, tool }, getToken = async () => login token
export function openReport(what, getToken) {
  return new Promise((done) => {
    const ai = what.kind === "ai";
    const { card, close } = sheet(ai ? "Report an AI result" : "Report this " + what.kind, "chelgy-report");
    para(card, "What's wrong with it?", "margin-bottom:8px;");
    let reason = "";
    const rows = REASONS.map((r) => {
      const l = el("label", "display:flex;gap:10px;align-items:center;min-height:40px;border-bottom:1px solid #eee;cursor:pointer;");
      const i = el("input", "width:18px;height:18px;margin:0;flex:none;"); i.type = "radio"; i.name = "chelgy-report-reason";
      i.onchange = () => { reason = r; err.textContent = ""; };
      l.append(i, el("span", "", r)); return l;
    });
    card.append(...rows);
    const box = el("textarea", "width:100%;box-sizing:border-box;margin-top:14px;padding:10px;border:1px solid #cfcac0;font:400 16px " + font + ";color:#111;background:#fff;resize:vertical;");
    box.rows = 3; box.maxLength = 500; box.placeholder = "Anything else we should know? (optional)"; box.setAttribute("aria-label", "Details"); card.appendChild(box);
    const prompt = ai && last && (!what.tool || Date.now() - last.at < 6 * 3600e3) ? last.prompt : "";
    if (ai) para(card, prompt ? "We'll include your last request so we can look into it." : "Tell us which result this is about.", "font-size:13px;color:#666;margin-top:8px;");
    const err = el("div", "color:#b3261e;font-size:14px;min-height:20px;margin-top:8px;"); err.setAttribute("role", "alert"); card.appendChild(err);
    const send = button("Send report", true), no = button("Cancel", false);
    no.onclick = () => { close(); done(false); };
    send.onclick = async () => {
      if (!reason) { err.textContent = "Please choose a reason."; return; }
      send.disabled = true; send.textContent = "Sending…"; err.textContent = "";
      try {
        const t = await getToken();
        const r = await fetch("/api/community", { method: "POST", headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) },
          body: JSON.stringify({ action: "report", kind: what.kind, postId: what.postId || null, commentId: what.commentId || null, author: what.author || "", snippet: what.snippet || "", tool: what.tool || (last && last.tool) || "", prompt, reason, details: box.value }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) throw new Error(d.error || "Your report didn't go through. Please try again.");
        close();
        const s = sheet("Report received", "chelgy-report-ok");
        para(s.card, "Thank you. Our team reviews every report, usually within 24 hours. Content that breaks our rules is removed, and the person who posted it can be suspended or banned.");
        if (d.id) para(s.card, "Reference: " + d.id, "font-size:14px;color:#666;");
        const ok = button("Done", true); ok.onclick = () => { s.close(); done(true); }; s.card.appendChild(ok); ok.focus();
      } catch (e) { err.textContent = (e && e.message) || "Your report didn't go through. Please try again."; send.disabled = false; send.textContent = "Send report"; }
    };
    card.append(send, no);
  });
}

// ── The one wrap ─────────────────────────────────────────────────────────────
function pathOf(input) {
  try { const u = new URL(typeof input === "string" ? input : input && input.url ? input.url : String(input), window.location.href); return u.origin === window.location.origin || /(^|\.)chelgy\.app$/.test(u.hostname) ? u.pathname : ""; } catch { return ""; }
}
export function installSafetyGate() {
  if (typeof window === "undefined" || !window.fetch || window.__chelgySafety) return;
  window.__chelgySafety = true;
  const real = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const path = pathOf(input), post = String((init && init.method) || (input && input.method) || "GET").toUpperCase() === "POST";
    const ai = post && AI.test(path);
    if (ai) {
      if (!aiSharingAllowed()) {
        // Several tools ask for two or three things at once. One "no" answers them all.
        const yes = Date.now() - declinedAt < 3000 ? false : await askAiSharing();
        if (!yes) return new Response(JSON.stringify({ error: "AI tools need your permission to share what you enter with our AI providers. Nothing was sent." }), { status: 403, headers: { "Content-Type": "application/json" } });
      }
      if (typeof (init && init.body) === "string") {
        try { const b = JSON.parse(init.body), p = b.prompt || b.scene || b.text || b.topic || b.brief || b.idea || b.about; if (typeof p === "string" && p.trim()) last = { tool: path.slice(5), prompt: p.trim().slice(0, 300), at: Date.now() }; } catch {}
      }
    }
    const res = await real(input, init);
    if ((ai && res.status >= 400) || (post && RESULTS.test(path))) {
      res.clone().json().then((d) => { if (d && d.blocked === true && d.error) showBlocked(d.error); }).catch(() => {});
    }
    return res;
  };
}
installSafetyGate();
