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

  let body: { action?: string; stream?: boolean; prompt?: string; images?: { media_type: string; data: string }[]; tier?: string; cost?: number };
  try { body = await req.json(); } catch { return json({ code: "bad_request", message: "JSON invalide" }, 400); }

  // État des clés (oui / non seulement, jamais leur valeur) : sert à l'écran « Moteurs de génération »
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (body.action === "status") return json({ ok: true, ai: !!apiKey, models: MODELS });
  if (!apiKey) return json({ code: "config", missing: "ANTHROPIC_API_KEY", message: "Clé ANTHROPIC_API_KEY manquante dans les secrets du serveur." }, 503);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // 1. Utilisateur connecté
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u, error: ue } = await admin.auth.getUser(token);
  if (ue || !u?.user) return json({ code: "unauthorized", message: "Connecte-toi pour utiliser l'IA." }, 401);
  const uid = u.user.id;

  // 2. Requête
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

  // 4. Appel à Claude (en flux continu si l'appli le demande : la progression affichée est réelle)
  const content: unknown[] = images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } }));
  content.push({ type: "text", text: prompt });
  const stream = body.stream === true;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2026-10-21", "content-type": "application/json" },
    body: JSON.stringify({ model: MODELS[tier], max_tokens: tier === "quick" ? 4000 : 12000, stream, messages: [{ role: "user", content }] }),
  });
  if (!r.ok || (stream && !r.body)) {
    const t = await r.text();
    console.error("Anthropic", r.status, t.slice(0, 500));
    if (r.status === 429 || r.status === 529) return json({ code: "rate_limited", message: "IA très sollicitée, réessaie dans un instant." }, 429);
    if (r.status === 401 || r.status === 403) return json({ code: "config", missing: "ANTHROPIC_API_KEY", message: "La clé ANTHROPIC_API_KEY est refusée par Anthropic : vérifie-la ou remplace-la." }, 503);
    if (r.status === 400 && /credit|billing|balance/i.test(t)) return json({ code: "ai_error", message: "Crédit Anthropic épuisé : recharge le compte de facturation de la clé API." }, 402);
    return json({ code: "ai_error", message: "Le service IA a renvoyé une erreur." }, 502);
  }

  // 5. Comptage des crédits (seulement si un texte a été produit)
  const count = async () => {
    await admin.from("docs").upsert({
      path: `usage/${uid}`, parent: "usage", id: uid,
      data: { month: month(), count: used + cost, role, updated: Date.now() },
      updated_at: new Date().toISOString(),
    });
  };

  if (!stream) {
    const msg = await r.json();
    const text = (msg.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("");
    if (text) await count();
    return json({ text, truncated: msg.stop_reason === "max_tokens", used: used + (text ? cost : 0), limit });
  }

  // Flux NDJSON vers l'appli : {"d":"texte"} … puis {"done":true,…} ou {"error":{…}}
  const enc = new TextEncoder();
  const out = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      let text = "", stop = "", pending = "", last = Date.now();
      const flush = () => { if (pending) { send({ d: pending }); pending = ""; last = Date.now(); } };
      try {
        const rd = r.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await rd.read();
          if (done) break;
          buf += value;
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith("data:")) continue;
            let ev: { type?: string; delta?: { type?: string; text?: string; stop_reason?: string }; error?: { message?: string } };
            try { ev = JSON.parse(line.slice(5)); } catch { continue; }
            if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
              text += ev.delta.text; pending += ev.delta.text;
              if (pending.length > 160 || Date.now() - last > 300) flush();
            } else if (ev.type === "message_delta" && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
            else if (ev.type === "error") throw new Error(ev.error?.message || "flux interrompu");
          }
        }
        flush();
        if (text) await count();
        send({ done: true, truncated: stop === "max_tokens", used: used + (text ? cost : 0), limit });
      } catch (e) {
        console.error("Flux Anthropic", String(e));
        flush();
        send({ error: { code: "ai_error", message: "La génération s'est interrompue. Relance-la." } });
      }
      ctrl.close();
    },
  });
  return new Response(out, { headers: { ...CORS, "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
});
