// ViralPilot — fonction serveur « render » : Engine Router (moteurs vidéo + voix studio)
// Une interface commune, un adaptateur par moteur. Chaque moteur s'active dès que sa clé est présente
// dans Edge Functions › Secrets. Aucune clé ne transite par le navigateur.
//
// Secrets (au moins un moteur) :
//   Seedance (BytePlus ModelArk) : ARK_API_KEY            [ARK_BASE_URL, SEEDANCE_MODEL, SEEDANCE_RESOLUTION]
//   Kling (Omni)                 : KLING_API_KEY  ou  KLING_ACCESS_KEY + KLING_SECRET_KEY   [KLING_BASE_URL, KLING_MODEL, KLING_RESOLUTION]
//   Runway                       : RUNWAY_API_KEY         [RUNWAY_MODEL, RUNWAY_IMAGE_MODEL, RUNWAY_API_VERSION]
//   Google (Gemini Omni Flash)   : GEMINI_API_KEY         [GOOGLE_VIDEO_MODEL, GOOGLE_VIDEO_RESOLUTION]
//   Voix studio (ElevenLabs)     : ELEVENLABS_API_KEY     [ELEVENLABS_MODEL, ELEVENLABS_DEFAULT_VOICE]
// Écrit d'après la documentation officielle de chaque fournisseur consultée le 14/12/2026 :
// à valider avec tes propres clés, les fournisseurs faisant évoluer leurs API.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const env = (k: string, d = "") => Deno.env.get(k) ?? d;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const month = () => new Date().toISOString().slice(0, 7);
const DEFAULT_PLANS: Record<string, { credits: number }> = {
  FREE: { credits: 15 }, CREATOR: { credits: 200 }, PRO: { credits: -1 },
  BETA_TESTER_UNLIMITED: { credits: -1 }, ADMIN: { credits: -1 },
};
// Secret(s) à ajouter pour brancher chaque moteur (affichés dans l'appli quand ils manquent)
const NEEDS: Record<string, string> = { seedance: "ARK_API_KEY", kling: "KLING_ACCESS_KEY et KLING_SECRET_KEY", runway: "RUNWAY_API_KEY", google: "GEMINI_API_KEY" };
const DEFAULT_COST: Record<string, number> = { seedance: 5, kling: 5, runway: 5, google: 5, voice: 1 };

type Shot = { n: number; prompt: string; dur: number; ratio: string; refs: string[]; names: string[] };
type Job = {
  id: string; user_id: string; project_id: string | null; shot: number; engine: string; model: string | null;
  kind: string; status: string; stage: string | null; provider_task_id: string | null; request: Shot;
  result_path: string | null; error: string | null; cost: number; attempts: number;
};
type Status = { state: "running" | "succeeded" | "failed"; url?: string; headers?: Record<string, string>; bytes?: Uint8Array; error?: string; next?: { task: string; stage: string } };
type Adapter = {
  id: string; name: string; ready: () => boolean; model: () => string;
  caps: () => { minDur: number; maxDur: number; ratios: string[]; refs: number; audio: boolean };
  submit: (s: Shot, jobId: string) => Promise<{ task: string; stage?: string }>;
  status: (j: Job) => Promise<Status>;
};

// ---------- utilitaires ----------
function b64(u8: Uint8Array) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); }
const b64url = (u8: Uint8Array) => b64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function call(url: string, init: RequestInit, label: string) {
  const r = await fetch(url, init);
  const t = await r.text();
  let j: any = null; try { j = JSON.parse(t); } catch { /* texte brut */ }
  if (!r.ok) {
    const m = j?.message || j?.error?.message || j?.error || j?.failure || t;
    throw new Error(`${label} ${r.status} : ${String(m).slice(0, 240)}`);
  }
  return j ?? t;
}
async function imageB64(url: string) {
  const r = await fetch(url); if (!r.ok) throw new Error("Image de référence illisible");
  return { data: b64(new Uint8Array(await r.arrayBuffer())), mime: r.headers.get("content-type") || "image/jpeg" };
}
const refLine = (s: Shot, fmt: (i: number) => string) =>
  s.refs.length ? `Character references: ${s.refs.map((_, i) => `${fmt(i)} is ${s.names[i] || "the main character"}`).join("; ")}. Keep their faces, hair, outfits and proportions exactly as in the references. ` : "";

// ---------- Seedance (BytePlus ModelArk) ----------
const ARK = () => env("ARK_BASE_URL", "https://ark.ap-southeast.bytepluses.com/api/v3");
const seedance: Adapter = {
  id: "seedance", name: "Seedance", ready: () => !!env("ARK_API_KEY"),
  model: () => env("SEEDANCE_MODEL", "dreamina-seedance-2-0-260128"),
  caps: () => ({ minDur: 4, maxDur: seedance.model().includes("2-5") ? 30 : 15, ratios: ["9:16", "16:9", "1:1"], refs: 4, audio: true }),
  async submit(s) {
    const refs = s.refs.slice(0, 4);
    const content: unknown[] = [{ type: "text", text: refLine({ ...s, refs }, (i) => `Image ${i + 1}`) + s.prompt }];
    refs.forEach((u) => content.push({ type: "image_url", image_url: { url: u }, role: "reference_image" }));
    const c = seedance.caps();
    const j = await call(`${ARK()}/contents/generations/tasks`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env("ARK_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: seedance.model(), content, ratio: s.ratio, duration: clamp(Math.round(s.dur), c.minDur, c.maxDur), resolution: env("SEEDANCE_RESOLUTION", "720p"), generate_audio: true, watermark: false }),
    }, "Seedance");
    return { task: String(j.id) };
  },
  async status(job) {
    const j = await call(`${ARK()}/contents/generations/tasks/${job.provider_task_id}`, { headers: { Authorization: `Bearer ${env("ARK_API_KEY")}` } }, "Seedance");
    if (j.status === "succeeded") return j.content?.video_url ? { state: "succeeded", url: j.content.video_url } : { state: "failed", error: "Aucune vidéo renvoyée" };
    if (["failed", "expired", "cancelled"].includes(j.status)) return { state: "failed", error: j.error?.message || j.status };
    return { state: "running" };
  },
};

// ---------- Kling (Omni Reference) ----------
const KB = () => env("KLING_BASE_URL", "https://api-singapore.klingai.com");
async function klingToken() {
  if (env("KLING_API_KEY")) return env("KLING_API_KEY");
  const ak = env("KLING_ACCESS_KEY"), sk = env("KLING_SECRET_KEY");
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const now = Math.floor(Date.now() / 1000);
  const head = enc({ alg: "HS256", typ: "JWT" }), body = enc({ iss: ak, exp: now + 1800, nbf: now - 5 });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(sk), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}
const kling: Adapter = {
  id: "kling", name: "Kling", ready: () => !!(env("KLING_API_KEY") || (env("KLING_ACCESS_KEY") && env("KLING_SECRET_KEY"))),
  model: () => env("KLING_MODEL", "kling-4.0"),
  caps: () => ({ minDur: 3, maxDur: 30, ratios: ["9:16", "16:9", "1:1"], refs: 7, audio: true }),
  async submit(s, jobId) {
    const refs = s.refs.slice(0, 7);
    const contents: unknown[] = [{ type: "prompt", text: refLine({ ...s, refs }, (i) => `@image_${i + 1}`) + s.prompt }];
    refs.forEach((u, i) => contents.push({ type: "refer_image", url: u, id: `image_${i + 1}` }));
    const j = await call(`${KB()}/omni-video/${kling.model()}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await klingToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ contents, settings: { resolution: env("KLING_RESOLUTION", "1080p"), duration: clamp(Math.round(s.dur), 3, 30), aspect_ratio: s.ratio, audio: "native" }, options: { external_task_id: jobId, watermark_info: { enabled: false } } }),
    }, "Kling");
    if (j.code && j.code !== 0) throw new Error(`Kling : ${j.message}`);
    return { task: String(j.data?.id) };
  },
  async status(job) {
    const j = await call(`${KB()}/tasks?task_ids=${encodeURIComponent(String(job.provider_task_id))}`, { headers: { Authorization: `Bearer ${await klingToken()}` } }, "Kling");
    const t = (j.data || [])[0];
    if (!t) return { state: "running" };
    if (t.status === "succeeded") { const o = (t.outputs || []).find((x: { type: string }) => x.type === "video"); return o ? { state: "succeeded", url: o.url } : { state: "failed", error: "Aucune vidéo renvoyée" }; }
    if (t.status === "failed") return { state: "failed", error: t.message || "échec" };
    return { state: "running" };
  },
};

// ---------- Runway (image clé cohérente puis vidéo) ----------
const RW = "https://api.dev.runwayml.com/v1";
const rwH = () => ({ Authorization: `Bearer ${env("RUNWAY_API_KEY")}`, "X-Runway-Version": env("RUNWAY_API_VERSION", "2024-11-06"), "Content-Type": "application/json" });
const RW_VIDEO: Record<string, string> = { "9:16": "720:1280", "16:9": "1280:720", "1:1": "960:960" };
const RW_IMAGE: Record<string, string> = { "9:16": "1080:1920", "16:9": "1920:1080", "1:1": "1080:1080" };
const tagOf = (n: string, i: number) => { let t = String(n || "").normalize("NFD").replace(/[^A-Za-z0-9_]/g, "").slice(0, 16); if (!/^[A-Za-z]/.test(t)) t = `Char${i + 1}`; return t.padEnd(3, "x"); };
const runway: Adapter = {
  id: "runway", name: "Runway", ready: () => !!env("RUNWAY_API_KEY"),
  model: () => env("RUNWAY_MODEL", "gen4.5"),
  caps: () => ({ minDur: 2, maxDur: 10, ratios: ["9:16", "16:9", "1:1"], refs: 3, audio: false }),
  async submit(s) {
    const refs = s.refs.slice(0, 3);
    if (refs.length) {
      // Étape 1 : image clé avec les personnages tagués (@Shanys…), puis étape 2 (dans status) : animation de cette image.
      const tags = refs.map((_, i) => tagOf(s.names[i], i));
      const j = await call(`${RW}/text_to_image`, {
        method: "POST", headers: rwH(),
        body: JSON.stringify({ model: env("RUNWAY_IMAGE_MODEL", "gen4_image"), promptText: `${tags.map((t) => "@" + t).join(" and ")}: ${s.prompt}`.slice(0, 1000), ratio: RW_IMAGE[s.ratio] || "1080:1920", referenceImages: refs.map((u, i) => ({ uri: u, tag: tags[i] })) }),
      }, "Runway");
      return { task: String(j.id), stage: "keyframe" };
    }
    const ratio = s.ratio === "16:9" ? "1280:720" : "720:1280"; // texte → vidéo : paysage ou portrait
    const j = await call(`${RW}/text_to_video`, {
      method: "POST", headers: rwH(),
      body: JSON.stringify({ model: runway.model(), promptText: s.prompt.slice(0, 1000), ratio, duration: clamp(Math.round(s.dur), 2, 10) }),
    }, "Runway");
    return { task: String(j.id), stage: "video" };
  },
  async status(job) {
    const j = await call(`${RW}/tasks/${job.provider_task_id}`, { headers: rwH() }, "Runway");
    if (j.status === "SUCCEEDED") {
      const out = (j.output || [])[0];
      if (job.stage === "keyframe") {
        const s = job.request;
        const v = await call(`${RW}/image_to_video`, {
          method: "POST", headers: rwH(),
          body: JSON.stringify({ model: runway.model(), promptImage: out, promptText: s.prompt.slice(0, 1000), ratio: RW_VIDEO[s.ratio] || "720:1280", duration: clamp(Math.round(s.dur), 2, 10) }),
        }, "Runway");
        return { state: "running", next: { task: String(v.id), stage: "video" } };
      }
      return out ? { state: "succeeded", url: out } : { state: "failed", error: "Aucune vidéo renvoyée" };
    }
    if (["FAILED", "CANCELLED"].includes(j.status)) return { state: "failed", error: j.failure || j.status };
    return { state: "running" };
  },
};

// ---------- Google (Gemini Omni Flash, Interactions API) ----------
const GB = "https://generativelanguage.googleapis.com/v1beta";
const gH = () => ({ "x-goog-api-key": env("GEMINI_API_KEY"), "Content-Type": "application/json" });
const google: Adapter = {
  id: "google", name: "Google Omni", ready: () => !!env("GEMINI_API_KEY"),
  model: () => env("GOOGLE_VIDEO_MODEL", "gemini-omni-1.1-flash"),
  caps: () => ({ minDur: 3, maxDur: 10, ratios: ["9:16", "16:9"], refs: 3, audio: true }),
  async submit(s) {
    const refs = s.refs.slice(0, 3);
    const input: unknown[] = [];
    for (const u of refs) { const im = await imageB64(u); input.push({ type: "image", data: im.data, mime_type: im.mime }); }
    input.push({ type: "text", text: refLine({ ...s, refs }, (i) => `<IMAGE_REF_${i}>`) + s.prompt + ` Duration: about ${clamp(Math.round(s.dur), 3, 10)} seconds.` });
    const j = await call(`${GB}/interactions`, {
      method: "POST", headers: gH(),
      body: JSON.stringify({ model: google.model(), input, response_format: { type: "video", aspect_ratio: s.ratio === "16:9" ? "16:9" : "9:16", resolution: env("GOOGLE_VIDEO_RESOLUTION", "720p"), delivery: "uri" }, background: true, store: true }),
    }, "Google");
    return { task: String(j.id) };
  },
  async status(job) {
    const j = await call(`${GB}/interactions/${job.provider_task_id}`, { headers: gH() }, "Google");
    if (j.status === "completed") {
      const step = (j.steps || []).find((x: { type: string }) => x.type === "model_output") || {};
      const v = (step.content || []).find((x: { type: string }) => x.type === "video");
      if (!v) return { state: "failed", error: "Aucune vidéo renvoyée" };
      if (v.data) return { state: "succeeded", bytes: Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0)) };
      return { state: "succeeded", url: v.uri, headers: { "x-goog-api-key": env("GEMINI_API_KEY") } };
    }
    if (["failed", "cancelled", "incomplete"].includes(j.status)) return { state: "failed", error: j.error?.message || j.status };
    return { state: "running" };
  },
};

const ENGINES: Record<string, Adapter> = { seedance, kling, runway, google };

// ---------- serveur ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ code: "bad_request", message: "POST attendu" }, 405);
  const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: u, error: ue } = await admin.auth.getUser(token);
  if (ue || !u?.user) return json({ code: "unauthorized", message: "Connecte-toi pour lancer un rendu." }, 401);
  const uid = u.user.id;
  let body: any; try { body = await req.json(); } catch { return json({ code: "bad_request", message: "JSON invalide" }, 400); }

  const get = async (path: string) => (await admin.from("docs").select("data").eq("path", path).maybeSingle()).data?.data ?? null;
  const put = (path: string, data: unknown) => {
    const [parent, id] = [path.split("/").slice(0, -1).join("/"), path.split("/").pop()!];
    return admin.from("docs").upsert({ path, parent, id, data, updated_at: new Date().toISOString() });
  };
  const [roleDoc, cfg] = await Promise.all([get(`roles/${uid}`), get("config/app")]);
  const role = (roleDoc?.role as string) || (cfg?.betaMode ? "BETA_TESTER_UNLIMITED" : (cfg?.defaultRole as string) || "FREE");
  const costs = { ...DEFAULT_COST, ...((cfg?.renderCost as Record<string, number>) ?? {}) };
  async function charge(n: number) {
    const plans = { ...DEFAULT_PLANS, ...((cfg?.plans as Record<string, { credits: number }>) ?? {}) };
    const limit = Number(plans[role]?.credits ?? 15);
    const usage = await get(`usage/${uid}`);
    const used = usage?.month === month() ? Number(usage?.count ?? 0) : 0;
    if (limit >= 0 && used + n > limit) return false;
    await put(`usage/${uid}`, { month: month(), count: used + n, role, updated: Date.now() });
    return true;
  }
  const signed = async (path: string) => (await admin.storage.from("renders").createSignedUrl(path, 60 * 60 * 24)).data?.signedUrl ?? null;
  const pub = async (j: Job) => ({ id: j.id, shot: j.shot, engine: j.engine, model: j.model, status: j.status, stage: j.stage, error: j.error, url: j.result_path ? await signed(j.result_path) : null });

  switch (body.action) {
    case "engines":
      return json({
        engines: Object.values(ENGINES).map((a) => ({ id: a.id, name: a.name, ready: a.ready(), needs: NEEDS[a.id], model: a.ready() ? a.model() : null, caps: a.caps() })),
        voice: !!env("ELEVENLABS_API_KEY"), voiceNeeds: "ELEVENLABS_API_KEY", cost: costs,
      });

    case "submit": {
      const a = ENGINES[String(body.engine)];
      if (!a || !a.ready()) return json({ code: "config", missing: a ? NEEDS[a.id] : "", message: a ? `Clé ${NEEDS[a.id]} manquante pour ${a.name}.` : "Moteur inconnu." }, 400);
      const chars = (await get("config/characters")) ?? {};
      const caps = a.caps();
      const shots: Shot[] = (Array.isArray(body.shots) ? body.shots : []).slice(0, 12).map((s: any, i: number) => {
        const ids: string[] = (Array.isArray(s.chars) ? s.chars : []).map(String).slice(0, caps.refs);
        const refs: string[] = [], names: string[] = [];
        ids.forEach((id, k) => { const r = (chars[id]?.refs ?? []).find((x: string) => /^https:\/\//.test(x)); if (r) { refs.push(r); names.push(String((s.names ?? [])[k] ?? id)); } });
        return { n: Number(s.n) || i + 1, prompt: String(s.prompt ?? "").slice(0, 4000), dur: Number(s.dur) || 8, ratio: caps.ratios.includes(s.ratio) ? s.ratio : caps.ratios[0], refs, names };
      }).filter((s: Shot) => s.prompt.trim());
      if (!shots.length) return json({ code: "bad_request", message: "Aucun plan à rendre." }, 400);
      const unit = Number(costs[a.id] ?? 5);
      if (!(await charge(unit * shots.length))) return json({ code: "quota", message: "Crédits insuffisants pour ce rendu." }, 402);
      const out: Job[] = []; let failed = 0;
      for (const s of shots) {
        const { data: row } = await admin.from("render_jobs").insert({ user_id: uid, project_id: String(body.projectId ?? ""), shot: s.n, engine: a.id, model: a.model(), kind: "video", status: "queued", request: s, cost: unit }).select().single();
        const job = row as Job;
        try {
          const r = await a.submit(s, job.id);
          const { data } = await admin.from("render_jobs").update({ provider_task_id: r.task, stage: r.stage ?? "video", status: "running", updated_at: new Date().toISOString() }).eq("id", job.id).select().single();
          out.push(data as Job);
        } catch (e) {
          failed++;
          const { data } = await admin.from("render_jobs").update({ status: "failed", error: String((e as Error).message).slice(0, 300), updated_at: new Date().toISOString() }).eq("id", job.id).select().single();
          out.push(data as Job);
        }
      }
      if (failed) await charge(-unit * failed); // les plans refusés ne sont pas facturés
      return json({ jobs: await Promise.all(out.map(pub)), failed });
    }

    case "poll": {
      let q = admin.from("render_jobs").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(48);
      if (body.projectId) q = q.eq("project_id", String(body.projectId));
      const { data } = await q;
      const jobs = (data ?? []) as Job[];
      const t0 = Date.now();
      for (const j of jobs) {
        if (j.status !== "running" || Date.now() - t0 > 40_000) continue;
        const a = ENGINES[j.engine]; if (!a || !a.ready()) continue;
        try {
          const st = await a.status(j);
          if (st.next) { Object.assign(j, { provider_task_id: st.next.task, stage: st.next.stage }); await admin.from("render_jobs").update({ provider_task_id: j.provider_task_id, stage: j.stage, updated_at: new Date().toISOString() }).eq("id", j.id); continue; }
          if (st.state === "failed") { Object.assign(j, { status: "failed", error: String(st.error ?? "échec").slice(0, 300) }); await admin.from("render_jobs").update({ status: j.status, error: j.error, updated_at: new Date().toISOString() }).eq("id", j.id); continue; }
          if (st.state === "succeeded") {
            let bytes = st.bytes;
            if (!bytes && st.url) { const r = await fetch(st.url, { headers: st.headers }); if (!r.ok) throw new Error(`téléchargement ${r.status}`); bytes = new Uint8Array(await r.arrayBuffer()); }
            const path = `${uid}/${j.id}.mp4`;
            const up = await admin.storage.from("renders").upload(path, bytes!, { contentType: "video/mp4", upsert: true });
            if (up.error) throw new Error(up.error.message);
            Object.assign(j, { status: "succeeded", result_path: path });
            await admin.from("render_jobs").update({ status: "succeeded", result_path: path, updated_at: new Date().toISOString() }).eq("id", j.id);
          }
        } catch (e) {
          j.attempts = (j.attempts ?? 0) + 1;
          const dead = j.attempts >= 6;
          await admin.from("render_jobs").update({ attempts: j.attempts, status: dead ? "failed" : "running", error: String((e as Error).message).slice(0, 300), updated_at: new Date().toISOString() }).eq("id", j.id);
          if (dead) Object.assign(j, { status: "failed", error: String((e as Error).message).slice(0, 300) });
        }
      }
      return json({ jobs: await Promise.all(jobs.map(pub)) });
    }

    case "voice": {
      if (!env("ELEVENLABS_API_KEY")) return json({ code: "config", missing: "ELEVENLABS_API_KEY", message: "Clé ELEVENLABS_API_KEY manquante pour la voix studio." }, 400);
      const voices = (await get("config/voices")) ?? {};
      const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 12).filter((l: any) => String(l?.text ?? "").trim());
      if (!lines.length) return json({ code: "bad_request", message: "Aucune réplique." }, 400);
      const unit = Number(costs.voice ?? 1);
      if (!(await charge(unit * lines.length))) return json({ code: "quota", message: "Crédits insuffisants pour les voix." }, 402);
      const audio: unknown[] = [];
      for (const [i, l] of lines.entries()) {
        const voiceId = String((l.charId && voices[l.charId]) || voices.default || env("ELEVENLABS_DEFAULT_VOICE"));
        if (!voiceId) { audio.push({ who: l.who, error: "Aucune voix définie" }); continue; }
        const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
          method: "POST", headers: { "xi-api-key": env("ELEVENLABS_API_KEY"), "Content-Type": "application/json" },
          body: JSON.stringify({ text: String(l.text).slice(0, 2000), model_id: env("ELEVENLABS_MODEL", "eleven_multilingual_v2") }),
        });
        if (!r.ok) { audio.push({ who: l.who, error: `ElevenLabs ${r.status}` }); continue; }
        const path = `${uid}/voice-${Date.now()}-${i}.mp3`;
        await admin.storage.from("renders").upload(path, new Uint8Array(await r.arrayBuffer()), { contentType: "audio/mpeg", upsert: true });
        audio.push({ who: l.who, url: await signed(path) });
      }
      return json({ audio });
    }

    case "setref": {
      if (role !== "ADMIN") return json({ code: "forbidden", message: "Réservé à l'administrateur." }, 403);
      const id = String(body.charId ?? "").replace(/[^a-z0-9_-]/gi, "").slice(0, 40);
      if (!id) return json({ code: "bad_request", message: "Personnage inconnu." }, 400);
      const chars = (await get("config/characters")) ?? {};
      let refs: string[] = chars[id]?.refs ?? [];
      if (body.clear) refs = [];
      else {
        const mime = /^image\/(png|jpeg|webp)$/.test(String(body.mime)) ? String(body.mime) : "image/jpeg";
        const bytes = Uint8Array.from(atob(String(body.data ?? "")), (c) => c.charCodeAt(0));
        if (!bytes.length || bytes.length > 8_000_000) return json({ code: "bad_request", message: "Image vide ou trop lourde (8 Mo max)." }, 400);
        const path = `${id}/${Date.now()}.${mime.split("/")[1]}`;
        const up = await admin.storage.from("characters").upload(path, bytes, { contentType: mime, upsert: true });
        if (up.error) return json({ code: "storage", message: up.error.message }, 500);
        refs = [admin.storage.from("characters").getPublicUrl(path).data.publicUrl, ...refs].slice(0, 4);
      }
      await put("config/characters", { ...chars, [id]: { refs, updated: Date.now() } });
      return json({ refs });
    }
  }
  return json({ code: "bad_request", message: "Action inconnue." }, 400);
});
