-- ViralPilot — rendu vidéo (Engine Router)
-- À exécuter une fois dans Supabase › SQL Editor, après schema.sql.
-- Crée la file des rendus et les deux espaces de stockage (vidéos privées, images de référence des personnages).

create table if not exists public.render_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text,
  shot integer not null default 1,
  engine text not null,
  model text,
  kind text not null default 'video',
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  stage text,
  provider_task_id text,
  request jsonb,
  result_path text,
  error text,
  cost integer not null default 0,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists render_jobs_user_project on public.render_jobs (user_id, project_id, created_at desc);

-- Chaque membre lit ses propres rendus ; seules les fonctions serveur (clé service_role) écrivent.
alter table public.render_jobs enable row level security;
drop policy if exists render_jobs_read_own on public.render_jobs;
create policy render_jobs_read_own on public.render_jobs for select to authenticated using (auth.uid() = user_id);

-- Stockage : vidéos et voix rendues (privé, liens signés 24 h) ; références des personnages (lecture publique).
insert into storage.buckets (id, name, public) values ('renders', 'renders', false) on conflict (id) do nothing;
insert into storage.buckets (id, name, public) values ('characters', 'characters', true) on conflict (id) do nothing;

-- Coût des rendus en crédits (modifiable ensuite dans Administration ou ici).
update public.docs
set data = data || jsonb_build_object('renderCost', jsonb_build_object('seedance', 5, 'kling', 5, 'runway', 5, 'google', 5, 'voice', 1))
where path = 'config/app' and not (data ? 'renderCost');
