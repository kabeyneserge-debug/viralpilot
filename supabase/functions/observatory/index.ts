// ViralPilot — fonction serveur « observatory » (veille hebdomadaire automatique)
// Cherche les tendances de la semaine sur le web avec Claude, puis écrit dans la base :
//   trends/<semaine>-NN, promptlib/<semaine>-NN et config/observatory. Supprime ce qui a plus de 6 semaines.
// Secrets requis : ANTHROPIC_API_KEY. Le jeton de la planification est gardé dans la base (table vp_private, cron_secret).
// Pour la désactiver « JWT verification » : la protection se fait par l'en-tête x-cron-secret.
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("AI_MODEL_OBSERVATORY") ?? "claude-sonnet-5-5";
const DOMAINS = ["kids", "adulte", "pub", "podcast", "film", "hook", "story", "edu", "infl"];

function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return { label: `${y}-W${String(w).padStart(2, "0")}`, index: y * 53 + w };
}
const weekIndex = (s: string) => { const m = /^(\d{4})-W(\d{2})$/.exec(s || ""); return m ? Number(m[1]) * 53 + Number(m[2]) : 0; };

const PROMPT = (week: string) => `Tu es l'Observatoire algorithmique de ViralPilot, une application de création vidéo pour créateurs francophones.
1) Utilise la recherche web pour trouver les tendances virales de la semaine (${week}) sur TikTok, Instagram Reels, YouTube Shorts, short dramas, pubs UGC, Stories, contenus éducatifs. Privilégie les sources de moins de 10 jours. N'invente aucune tendance ni aucun chiffre.
2) Sélectionne 8 à 10 tendances exploitables. Écarte tout ce qui est dangereux, haineux, sexuel ou impliquant des mineurs réels.
3) Écris 9 à 12 prompts PRÊTS À COPIER-COLLER inspirés de ces tendances, couvrant au moins 5 catégories parmi : ${DOMAINS.join(", ")} (kids = mini-série enfant avec Shanys 8 ans et Raphaël 7 ans possible ; adulte = drama, romance, humour, suspense sans contenu explicite ; pub ; podcast = podcast & création ; film ; hook ; story ; edu ; infl = influenceurs IA multilingues). Au moins 3 prompts de type "Vidéo" (en anglais, 9:16, 15 s max, sujet, action, cadrage, caméra, lumière, style, commençant par [LOCK PERSONNAGE] si un personnage apparaît). Les autres en français, type "IA". Éléments à personnaliser entre [CROCHETS EN MAJUSCULES]. Interdits : statistiques ou chiffres inventés, personnes réelles, marques de tiers, œuvres protégées.
Rédige tout avec tes propres mots, sans longue citation.
Réponds à la fin UNIQUEMENT avec un objet JSON valide :
{"trends":[{"title":"","platform":"TikTok|Instagram Reels|YouTube Shorts|Multi-plateforme","format":"","hook":"","why":"","idea":"","tags":[""],"source":""}],"prompts":[{"title":"","domain":"","type":"IA|Vidéo","text":"","usage":"","tags":[""],"trend":""}]}`;

Deno.serve(async (req) => {
  // Jeton de la veille : celui gardé dans la base (vp_private.cron_secret) ou, à défaut, le secret CRON_SECRET
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const given = req.headers.get("x-cron-secret") || "";
  let ok = !!given && given === (Deno.env.get("CRON_SECRET") || "");
  if (!ok && given) {
    const { data } = await db.from("vp_private").select("v").eq("k", "cron_secret").maybeSingle();
    ok = !!data?.v && data.v === given;
  }
  if (!ok) return new Response("forbidden", { status: 403 });
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return new Response("ANTHROPIC_API_KEY manquante", { status: 500 });
  const wk = isoWeek();

  // Conversation avec l'outil de recherche web (les longues recherches peuvent nécessiter plusieurs tours : pause_turn)
  const messages: unknown[] = [{ role: "user", content: PROMPT(wk.label) }];
  let final = "";
  for (let turn = 0; turn < 4; turn++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2026-10-21", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 12000, messages, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 8 }] }),
    });
    if (!r.ok) return new Response(`Erreur Anthropic ${r.status}: ${(await r.text()).slice(0, 300)}`, { status: 502 });
    const msg = await r.json();
    final = (msg.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
    if (msg.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: msg.content });
  }
  const a = final.indexOf("{"), b = final.lastIndexOf("}");
  let out: { trends?: Record<string, unknown>[]; prompts?: Record<string, unknown>[] } = {};
  try { out = JSON.parse(final.slice(a, b + 1)); } catch { return new Response("Réponse illisible", { status: 502 }); }

  const now = Date.now();
  const rows: Record<string, unknown>[] = [];
  (out.trends ?? []).slice(0, 10).forEach((t, i) => {
    const id = `${wk.label}-${String(i + 1).padStart(2, "0")}`;
    rows.push({ path: `trends/${id}`, parent: "trends", id, data: { ...t, week: wk.label, created: now - i * 1000 } });
  });
  (out.prompts ?? []).filter((p) => p && p.text).slice(0, 12).forEach((p, i) => {
    const id = `${wk.label}-${String(i + 1).padStart(2, "0")}`;
    const domain = DOMAINS.includes(String(p.domain)) ? p.domain : "hook";
    rows.push({ path: `promptlib/${id}`, parent: "promptlib", id, data: { ...p, domain, type: p.type === "Vidéo" ? "Vidéo" : "IA", week: wk.label, created: now - i * 1000 } });
  });
  if (rows.length) await db.from("docs").upsert(rows);

  // Nettoyage : plus de 6 semaines
  const { data: old } = await db.from("docs").select("path,data").in("parent", ["trends", "promptlib"]);
  const stale = (old ?? []).filter((r) => wk.index - weekIndex(String(r.data?.week)) > 6).map((r) => r.path);
  if (stale.length) await db.from("docs").delete().in("path", stale);

  const label = new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
  await db.from("docs").upsert({ path: "config/observatory", parent: "config", id: "observatory",
    data: { lastRun: label, week: wk.label, count: (out.trends ?? []).length, prompts: (out.prompts ?? []).length, updated: now } });

  return new Response(JSON.stringify({ week: wk.label, trends: (out.trends ?? []).length, prompts: (out.prompts ?? []).length, removed: stale.length }), { headers: { "Content-Type": "application/json" } });
});
