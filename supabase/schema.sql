-- =====================================================================
-- ViralPilot — base de données Supabase (à coller dans SQL Editor › Run)
-- Crée la table des données, la sécurité par utilisateur (RLS),
-- les fonctions d’administration et les données de départ.
-- Le script peut être relancé sans risque.
-- =====================================================================

create table if not exists public.docs (
  path        text primary key,
  parent      text not null,
  id          text not null,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);
create index if not exists docs_parent_idx on public.docs (parent);

-- Est-ce que l’utilisateur connecté est administrateur ?
create or replace function public.vp_is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.docs
    where path = 'roles/' || auth.uid()::text and data->>'role' = 'ADMIN'
  );
$$;

alter table public.docs enable row level security;

drop policy if exists docs_read on public.docs;
drop policy if exists docs_user_insert on public.docs;
drop policy if exists docs_user_update on public.docs;
drop policy if exists docs_user_delete on public.docs;
drop policy if exists docs_admin_all on public.docs;

-- Lecture : son espace privé, les contenus partagés (réglages, tendances, prompts de la semaine),
-- son rôle et son compteur ; l’admin lit tout sauf les espaces privés des membres.
create policy docs_read on public.docs for select to authenticated using (
  path like 'data/users/' || auth.uid()::text || '/%'
  or split_part(path, '/', 1) in ('config', 'trends', 'promptlib')
  or path in ('roles/' || auth.uid()::text, 'usage/' || auth.uid()::text, 'members/' || auth.uid()::text)
  or (public.vp_is_admin() and split_part(path, '/', 1) <> 'data')
);

-- Écriture : chacun écrit uniquement dans son espace privé et sa fiche membre.
create policy docs_user_insert on public.docs for insert to authenticated with check (
  path like 'data/users/' || auth.uid()::text || '/%' or path = 'members/' || auth.uid()::text
);
create policy docs_user_update on public.docs for update to authenticated
  using (path like 'data/users/' || auth.uid()::text || '/%' or path = 'members/' || auth.uid()::text)
  with check (path like 'data/users/' || auth.uid()::text || '/%' or path = 'members/' || auth.uid()::text);
create policy docs_user_delete on public.docs for delete to authenticated using (
  path like 'data/users/' || auth.uid()::text || '/%'
);

-- Administration : rôles, réglages, tendances, prompts (jamais les espaces privés ni les compteurs de crédits).
create policy docs_admin_all on public.docs for all to authenticated
  using (public.vp_is_admin() and split_part(path, '/', 1) in ('config', 'trends', 'promptlib', 'roles', 'members'))
  with check (public.vp_is_admin() and split_part(path, '/', 1) in ('config', 'trends', 'promptlib', 'roles', 'members'));

-- Donner le rôle d’administrateur à un compte (à lancer dans SQL Editor après avoir créé ton compte dans l’app) :
--   select public.vp_make_admin('ton-adresse@email.com');
create or replace function public.vp_make_admin(user_email text)
returns text language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  select id into uid from auth.users where lower(email) = lower(user_email);
  if uid is null then return 'Aucun compte avec cet e-mail : crée d’abord ton compte dans l’application.'; end if;
  insert into public.docs (path, parent, id, data)
  values ('roles/' || uid::text, 'roles', uid::text, jsonb_build_object('role', 'ADMIN', 'updated', extract(epoch from now()) * 1000))
  on conflict (path) do update set data = excluded.data, updated_at = now();
  return 'OK : ' || user_email || ' est administrateur.';
end;
$$;
revoke execute on function public.vp_make_admin(text) from public, anon, authenticated;

-- Données de départ (réglages, tendances et prompts de la semaine) ----------------------------
insert into public.docs(path,parent,id,data) values
('trends/2026-W51-01','trends','2026-W51-01','{"created": 1797237000000, "format": "Histoire sérialisée sur 4 à 6 vidéos, chaque épisode finit sur une question", "hook": "Épisode 1 : personne ne devait ouvrir ce colis avant vendredi.", "idea": "Transforme ton offre ou ton quotidien de créateur en mini-série de 5 épisodes avec cliffhanger, et réponds aux théories en commentaires.", "platform": "TikTok", "source": "TikTok Next 2027 via Tubefilter", "tags": ["série", "storytelling", "marque"], "title": "Lore drops : ta marque en mini-série", "week": "2026-W51", "why": "TikTok annonce pour 2027 des marques qui racontent des histoires feuilletonnées, façon microdrama, et qui répondent en commentaires."}'::jsonb),
('trends/2026-W51-02','trends','2026-W51-02','{"created": 1797236999000, "format": "Épisodes de 60 à 90 s, révélation dès la 1re seconde, cliffhanger final", "hook": "Il a payé ma dette… et maintenant il veut mon nom de famille.", "idea": "Lance une romance ou un drama familial en 3 épisodes avec des influenceurs IA récurrents, puis teste quel épisode 1 retient le mieux.", "platform": "Multi-plateforme", "source": "Mintegral via Marketing Dive", "tags": ["drama", "love", "série"], "title": "Micro-dramas verticaux de 60 secondes", "week": "2026-W51", "why": "Les apps de short drama ont presque doublé leurs téléchargements au 1er semestre 2026 et les annonceurs y ont plus que doublé."}'::jsonb),
('trends/2026-W51-03','trends','2026-W51-03','{"created": 1797236998000, "format": "5 à 8 diapos ou plans de chiffres de l’année, design de bilan festif", "hook": "Mon année 2026 en 6 chiffres (le 4e m’a surpris).", "idea": "Transforme tes chiffres (clients, vidéos, ventes, kilomètres) en récap animé avec ton influenceur IA en voix off, design maison.", "platform": "Instagram", "source": "New Engen", "tags": ["récap", "fin d''année", "data"], "title": "Récap 2026 façon « Wrapped »", "week": "2026-W51", "why": "Le bilan de fin d’année est le format que les marques reprennent le plus cette semaine : instantanément reconnaissable et valorisant pour l’audience."}'::jsonb),
('trends/2026-W51-05','trends','2026-W51-05','{"created": 1797236996000, "format": "8 à 12 s : une carte bancaire tape plusieurs produits au rythme d’un bip festif", "hook": "Où est passé ton 13e mois ? Ici. Et ici. Et ici…", "idea": "Guide cadeaux express de 5 produits, chaque tap = un plan produit, avec ton influenceuse IA qui réagit.", "platform": "Instagram Reels", "source": "New Engen", "tags": ["e-commerce", "cadeaux", "noël"], "title": "« Où est passé tout ton argent ? »", "week": "2026-W51", "why": "Format idéal pour les guides cadeaux et les meilleures ventes de décembre."}'::jsonb),
('trends/2026-W51-06','trends','2026-W51-06','{"created": 1797236995000, "format": "Phrase faussement modeste puis montage rapide : un plan par mois", "hook": "J’ai l’impression de n’avoir rien fait cette année…", "idea": "Montage 12 plans sur ton année de créateur ou de marque : 1er client, lancement, échec, victoire.", "platform": "Instagram Reels", "source": "New Engen", "tags": ["récap", "motivation", "personal branding"], "title": "« J’ai l’impression de n’avoir rien fait cette année »", "week": "2026-W51", "why": "Contraste modestie / accomplissements qui donne envie de regarder jusqu’au bout."}'::jsonb),
('trends/2026-W51-07','trends','2026-W51-07','{"created": 1797236994000, "format": "5 à 10 s : un son familier de ton métier enchaîne sur une ambiance festive", "hook": "Le bruit de la machine à café ce matin était… bizarre.", "idea": "Ton son signature (machine, clavier, ciseaux, carton) qui se transforme en jingle festif original.", "platform": "Instagram Reels", "source": "New Engen", "tags": ["sound design", "noël", "marque"], "title": "Le bruit du quotidien qui bascule en Noël", "week": "2026-W51", "why": "Signale l’esprit des fêtes sans vente forcée ; utilise un son original pour les comptes pro."}'::jsonb),
('trends/2026-W51-08','trends','2026-W51-08','{"created": 1797236993000, "format": "Plans lents, voix posée, souvenirs de famille, anti-optimisation", "hook": "Mon arrière-grand-mère avait une règle pour les dimanches.", "idea": "Vlog lent en marchant avec un influenceur senior (Mamadou, Jacqueline) qui raconte une leçon de vie, musique douce originale.", "platform": "TikTok", "source": "TikTok Next 2027 via Tubefilter", "tags": ["seniors", "vlog", "sagesse"], "title": "Slow living et nostalgie heureuse", "week": "2026-W51", "why": "TikTok prévoit en 2027 un retour au ralentissement et à l’optimisme nostalgique, en réaction à la fatigue de l’optimisation."}'::jsonb),
('trends/2026-W51-09','trends','2026-W51-09','{"created": 1797236992000, "format": "Codes et argot Gen Z utilisés avec justesse, jamais forcés", "hook": "Ma grand-mère vient de m’expliquer ce que veut dire « aura ».", "idea": "Sketch intergénérationnel : un influenceur senior apprend l’argot à un ado, chute comique, ton bienveillant.", "platform": "TikTok", "source": "TikTok Next 2027 via Tubefilter", "tags": ["humour", "sketch", "gen z"], "title": "Aura farming, mais avec fluidité", "week": "2026-W51", "why": "TikTok prévient que la maîtrise des codes fait la différence et que les marques qui en font trop se ridiculisent."}'::jsonb),
('trends/2026-W51-10','trends','2026-W51-10','{"created": 1797236991000, "format": "POV souvenir en plans doux, texte à l’écran, instrumental nostalgique", "hook": "POV : tu réalises que c’était la dernière fois.", "idea": "Épisode drama ou love de 30 s en POV, influenceurs IA cohérents, musique originale (évite les titres sous licence pour les pubs).", "platform": "TikTok", "source": "Virlo", "tags": ["pov", "drama", "émotion"], "title": "POV nostalgique sur instrumental mélancolique", "week": "2026-W51", "why": "Le POV nostalgique est au pic cette semaine sur TikTok."}'::jsonb),
('promptlib/2026-W51-01','promptlib','2026-W51-01','{"created": 1797240800000, "domain": "adulte", "tags": ["série", "marque", "storytelling"], "text": "Transforme [MARQUE OU ACTIVITÉ] en mini-série verticale de 5 épisodes de 45 secondes. Chaque épisode révèle un indice sur [MYSTÈRE OU PROJET] et finit sur une question posée aux abonnés. Donne pour chaque épisode : hook des 3 premières secondes, 4 plans, réplique clé, cliffhanger, et la réponse à poster en commentaire pour relancer la discussion. Aucun chiffre inventé.", "title": "Ta marque en mini-série (lore drop)", "trend": "Lore drops : ta marque en mini-série", "type": "IA", "usage": "Tendance : histoires de marque feuilletonnées.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-02','promptlib','2026-W51-02','{"created": 1797240799000, "domain": "adulte", "tags": ["drama", "série"], "text": "Écris l’épisode 1 d’un micro-drama vertical de 60 secondes sur [PRÉMISSE] : révélation choc à la première seconde, deux personnages aux intérêts opposés, un retournement à 40 secondes, cliffhanger final. Dialogues de moins de 10 mots, 7 plans, indications de jeu. Propose ensuite 3 titres d’épisode 2.", "title": "Épisode 1 de micro-drama 60 s", "trend": "Micro-dramas verticaux de 60 secondes", "type": "IA", "usage": "Tendance : explosion des micro-dramas verticaux.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-03','promptlib','2026-W51-03','{"created": 1797240798000, "domain": "hook", "tags": ["récap", "fin d''année"], "text": "Crée un récap de fin d’année façon « Wrapped » pour [MON COMPTE OU MA MARQUE] à partir de ces données réelles : [MES CHIFFRES ET MOMENTS DE L’ANNÉE]. Propose 6 écrans (titre, chiffre ou moment, phrase courte), un hook d’ouverture, une voix off de 30 secondes et un CTA pour 2027. N’ajoute aucun chiffre que je n’ai pas fourni.", "title": "Mon année 2026 en récap", "trend": "Récap 2026 façon « Wrapped »", "type": "IA", "usage": "Tendance : récaps de fin d’année.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-04','promptlib','2026-W51-04','{"created": 1797240797000, "domain": "pub", "tags": ["e-commerce", "noël"], "text": "Écris une vidéo de 12 secondes « Où est passé tout ton argent ? » pour [BOUTIQUE OU NICHE] : 5 produits ([PRODUITS]), un plan par produit cadencé sur un bip festif original, texte à l’écran de 3 mots par produit, réaction finale face caméra et CTA vers le lien. Ton complice, sans fausse promo.", "title": "Guide cadeaux express au rythme du bip", "trend": "« Où est passé tout ton argent ? »", "type": "IA", "usage": "Tendance : guides cadeaux de décembre.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-05','promptlib','2026-W51-05','{"created": 1797240796000, "domain": "podcast", "tags": ["sound design", "noël"], "text": "Mon métier produit ce son typique : [SON DU QUOTIDIEN]. Imagine 3 vidéos de 8 secondes où ce son se transforme en ambiance festive originale : déroulé plan par plan, brief musical (tempo, instruments), texte à l’écran. Musique entièrement originale, utilisable par un compte professionnel.", "title": "Le son de ton métier qui devient jingle", "trend": "Le bruit du quotidien qui bascule en Noël", "type": "IA", "usage": "Tendance : bruit du quotidien qui bascule en Noël.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-06','promptlib','2026-W51-06','{"created": 1797240795000, "domain": "podcast", "tags": ["seniors", "vlog"], "text": "Vertical 9:16, 12 seconds. [LOCK PERSONNAGE], a warm senior storyteller, walks slowly along a quiet tree-lined path in soft winter morning light, talking calmly to camera with accurate lip-sync, gentle handheld tracking at walking pace, breath visible in the cold air, muted warm color grade, peaceful nostalgic mood, natural skin texture, photorealistic.", "title": "Vlog lent avec un influenceur senior", "trend": "Slow living et nostalgie heureuse", "type": "Vidéo", "usage": "Tendance : slow living et nostalgie. Remplace [LOCK PERSONNAGE] par le bloc d’identité de Mamadou ou Jacqueline.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-07','promptlib','2026-W51-07','{"created": 1797240794000, "domain": "adulte", "tags": ["humour", "sketch"], "text": "Écris un sketch de 35 secondes où [PERSONNAGE SENIOR] demande à [ADO] ce que veut dire l’expression [EXPRESSION À LA MODE], puis la réutilise de travers devant [SITUATION]. Trois répliques, une chute, des expressions du visage indiquées, humour tendre et bienveillant.", "title": "Sketch : la grand-mère et l’argot", "trend": "Aura farming, mais avec fluidité", "type": "IA", "usage": "Tendance : maîtriser les codes Gen Z sans forcer.", "week": "2026-W51"}'::jsonb),
('promptlib/2026-W51-08','promptlib','2026-W51-08','{"created": 1797240793000, "domain": "film", "tags": ["pov", "émotion"], "text": "Vertical 9:16, 10 seconds. POV shot through the eyes of [LOCK PERSONNAGE] looking at [SOUVENIR] on a sunlit table, slow focus pull from foreground object to a faded photograph, dust in the light beam, warm desaturated film look, soft grain, melancholic nostalgic mood, gentle camera drift, photorealistic.", "title": "POV nostalgique en 30 secondes", "trend": "POV nostalgique sur instrumental mélancolique", "type": "Vidéo", "usage": "Tendance : POV nostalgique. Associe une musique instrumentale originale.", "week": "2026-W51"}'::jsonb),
('config/app','config','app','{"betaMode": false, "defaultRole": "FREE", "plans": {"FREE": {"n": "Gratuit", "price": "0 €", "credits": 15, "link": ""}, "CREATOR": {"n": "Créateur", "price": "19 €/mois", "credits": 200, "link": ""}, "PRO": {"n": "Pro", "price": "49 €/mois", "credits": -1, "link": ""}}}'::jsonb),
('config/observatory','config','observatory','{"lastRun": "14 décembre 2026", "week": "2026-W51", "count": 9, "prompts": 8}'::jsonb)
on conflict (path) do nothing;
