-- =====================================================================
-- ViralPilot — réglages privés du serveur (jamais lisibles depuis l'appli)
-- cron_secret : jeton de la veille du lundi. Il est créé et lu dans la base,
-- donc la planification et la fonction « observatory » utilisent toujours le même.
-- =====================================================================
create table if not exists public.vp_private (k text primary key, v text not null);
alter table public.vp_private enable row level security;
revoke all on table public.vp_private from anon, authenticated;
grant select on table public.vp_private to service_role;
insert into public.vp_private (k, v)
values ('cron_secret', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
on conflict (k) do nothing;
