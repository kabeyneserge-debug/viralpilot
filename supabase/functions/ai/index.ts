// ViralPilot — fonction serveur « ai »
// Vérifie l'utilisateur connecté, applique son quota de crédits, puis appelle l'API Claude d'Anthropic.
// Secret requis (Edge Functions › Secrets) : ANTHROPIC_API_KEY
// Secrets optionnels : AI_MODEL_QUICK, AI_MODEL_DEFAULT, AI_MODEL_COMPLEX
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const MODELS: Record<string, string> = {
  quick: Deno.env.get("AI_MODEL_QUICK") ?? "claude-haiku-5-5",
  default: Deno.env.get("AI_MODEL_DEFAULT") ?? "claude-sonnet-5-5",
  complex: Deno.env.get("AI_MODEL_COMPLEX") ?? "claude-opus-5-5",
};
const DEFAULT_PLANS: Record<string, { credits: number }> = {
  FREE: { credits: 15 }, CREATOR: { credits: 200 }, PRO: { credits: -1 },
  BETA_TESTER_UNLIMITED: { credits: -1 }, ADMIN: { credits: -1 },
};
const month = () => new Date().toISOString().slice(0, 7);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ code: "bad_request", message: "POST attendu" }, 405);

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ code: "config", message: "Clé ANTHROPIC_API_KEY manquante dans les secrets Supabase." }, 500);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // 1. Utilisateur connecté
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u, error: ue } = await admin.auth.getUser(token);
  if (ue || !u?.user) return json({ code: "unauthorized", message: "Connecte-toi pour utiliser l'IA." }, 401);
  const uid = u.user.id;

  // 2. Requête
  let body: { prompt?: string; images?: { media_type: string; data: string }[]; tier?: string; cost?: number };
  try { body = await req.json(); } catch { return json({ code: "bad_request", message: "JSON invalide" }, 400); }
  const prompt = String(body.prompt ?? "").slice(0, 60000);
  if (!prompt.trim()) return json({ code: "bad_request", message: "Prompt vide" }, 400);
  const tier = ["quick", "default", "complex"].includes(String(body.tier)) ? String(body.tier) : "default";
  const cost = Math.min(2, Math.max(1, Math.round(Number(body.cost) || 1)));
  const images = (Array.isArray(body.images) ? body.images : [])
    .filter((i) => i && /^image\/(jpeg|png|webp|gif)$/.test(i.media_type) && typeof i.data === "string" && i.data.length < 7_000_000)
    .slice(0, 8);

  // 3. Rôle et quota (calculés côté serveur, impossibles à contourner depuis le navigateur)
  const get = async (path: string) => (await admin.from("docs").select("data").eq("path", path).maybeSingle()).data?.data ?? null;
  const [roleDoc, cfg, usage] = await Promise.all([get(`roles/${uid}`), get("config/app"), get(`usage/${uid}`)]);
  const plans = { ...DEFAULT_PLANS, ...((cfg?.plans as Record<string, { credits: number }>) ?? {}) };
  const role = (roleDoc?.role as string) || (cfg?.betaMode ? "BETA_TESTER_UNLIMITED" : (cfg?.defaultRole as string) || "FREE");
  const limit = Number(plans[role]?.credits ?? DEFAULT_PLANS.FREE.credits);
  const used = usage?.month === month() ? Number(usage?.count ?? 0) : 0;
  if (limit >= 0 && used + cost > limit) {
    return json({ code: "quota", message: `Crédits IA du mois épuisés (${limit}). Passe à l'offre supérieure.` }, 402);
  }

  // 4. Appel à Claude
  const content: unknown[] = images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } }));
  content.push({ type: "text", text: prompt });
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2026-10-21", "content-type": "application/json" },
    body: JSON.stringify({ model: MODELS[tier], max_tokens: tier === "quick" ? 4000 : 12000, messages: [{ role: "user", content }] }),
  });
  if (!r.ok) {
    const t = await r.text();
    console.error("Anthropic", r.status, t.slice(0, 500));
    if (r.status === 429 || r.status === 529) return json({ code: "rate_limited", message: "IA très sollicitée, réessaie dans un instant." }, 429);
    return json({ code: "ai_error", message: "Le service IA a renvoyé une erreur." }, 502);
  }
  const msg = await r.json();
  const text = (msg.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");

  // 5. Comptage des crédits
  await admin.from("docs").upsert({
    path: `usage/${uid}`, parent: "usage", id: uid,
    data: { month: month(), count: used + cost, role, updated: Date.now() },
    updated_at: new Date().toISOString(),
  });

  return json({ text, truncated: msg.stop_reason === "max_tokens", used: used + cost, limit });
});
