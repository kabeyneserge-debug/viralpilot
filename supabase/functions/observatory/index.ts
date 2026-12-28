// ViralPilot — fonction serveur « observatory » (veille hebdomadaire automatique)
// Cherche les tendances de la semaine sur le web avec Claude, puis écrit dans la base :
//   trends/<semaine>-NN, promptlib/<semaine>-NN, 2 scénarios complets promptlib/<semaine>-S1 et S2, et config/observatory. Supprime ce qui a plus de 6 semaines.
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

// Scénarios complets de la semaine (format texte lu par l'appli : une lettre par ligne)
const SCEN_CATS = ["drama", "film", "kserie", "kfilm", "monde", "kaven", "classik", "clip"];
const SCEN_PROMPT = (cats: string[], trends: string) => `Écris 2 scénarios vidéo COMPLETS en français, prêts à tourner, un par catégorie : ${cats.join(" puis ")}.
Catégories : drama = épisode 1 de série dramatique adulte ; film = mini-film adulte complet ; kserie = épisode 1 de dessin animé à épisodes ; kfilm = mini-film d'animation enfant complet ; monde = conte traditionnel d'un pays réinventé en dessin animé ; kaven = épisode 1 d'aventure enfant ; classik = grand classique libre de droits (auteur mort depuis plus de 70 ans) réinventé pour adultes ; clip = clip musical avec paroles originales.
Durée au choix : 6 scènes (1 min), 10 scènes (2 min) ou 14 scènes (3 min) ; 5 à 14 secondes par scène ; 1 à 3 répliques naturelles par scène ; vraie chute. Tendances du moment, à utiliser seulement si c'est naturel : ${trends || "aucune"}.
Interdits : personnes réelles, marques, œuvres ou adaptations protégées, chansons existantes, scène explicite, violence graphique. Enfants : toujours bienveillant, personnages en "stylized 3D cartoon". Adultes : personnages majeurs.
FORMAT STRICT, une information par ligne, champs séparés par " | ", sans autre texte ; sépare les 2 scénarios par une ligne contenant seulement ===
@ categorie | style | titre | musique avec tempo
O origine (seulement pour monde et classik)
L résumé en une ou deux phrases
H phrase d'accroche | image d'accroche
R refrain, vers séparés par / (seulement pour clip)
C nom | rôle | identité visuelle précise en anglais | voix
D nom du décor | description | lumière
S durée en secondes | nom exact du décor | plan | action | son | prompt vidéo en anglais
> Nom exact du personnage: réplique
N titre d'un épisode suivant | son suspense (4 lignes, seulement pour drama, kserie, kaven)`;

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
  // Deux nouveaux scénarios complets (un échec ici n'empêche pas les tendances et les prompts d'être publiés)
  let scenarios = 0;
  try {
    const k = (wk.index * 2) % SCEN_CATS.length;
    const cats = [SCEN_CATS[k], SCEN_CATS[(k + 3) % SCEN_CATS.length]];
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2026-10-21", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 10000, messages: [{ role: "user", content: SCEN_PROMPT(cats, (out.trends ?? []).slice(0, 5).map((t) => String(t.title)).join(" ; ")) }] }),
    });
    if (r.ok) {
      const m = await r.json();
      const txt = (m.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
      txt.split(/^===\s*$/m).map((x: string) => x.trim()).filter((x: string) => /^@ /m.test(x) && /^S /m.test(x) && /^C /m.test(x)).slice(0, 2).forEach((x: string, i: number) => {
        const id = `${wk.label}-S${i + 1}`;
        const scen = x.slice(x.search(/^@ /m));
        rows.push({ path: `promptlib/${id}`, parent: "promptlib", id, data: { type: "Scénario", domain: "film", title: (scen.split("\n")[0].split(" | ")[2] || "Scénario").trim(), scen, week: wk.label, created: now - (50 + i) * 1000 } });
        scenarios++;
      });
    } else console.error("Scénarios", r.status);
  } catch (e) { console.error("Scénarios", String(e)); }
  if (rows.length) await db.from("docs").upsert(rows);

  // Nettoyage : plus de 6 semaines
  const { data: old } = await db.from("docs").select("path,data").in("parent", ["trends", "promptlib"]);
  const stale = (old ?? []).filter((r) => wk.index - weekIndex(String(r.data?.week)) > 6).map((r) => r.path);
  if (stale.length) await db.from("docs").delete().in("path", stale);

  const label = new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
  await db.from("docs").upsert({ path: "config/observatory", parent: "config", id: "observatory",
    data: { lastRun: label, week: wk.label, count: (out.trends ?? []).length, prompts: (out.prompts ?? []).length, scenarios, updated: now } });

  return new Response(JSON.stringify({ week: wk.label, trends: (out.trends ?? []).length, prompts: (out.prompts ?? []).length, scenarios, removed: stale.length }), { headers: { "Content-Type": "application/json" } });
});
