-- =====================================================================
-- ViralPilot — accès des rôles à l'API (projets Supabase créés après le 30 mai 2026)
-- Depuis 2026, Supabase n'ouvre plus automatiquement les nouvelles tables à l'API :
-- il faut des GRANT explicites. La sécurité reste assurée par les règles RLS.
--   authenticated : utilisateurs connectés de l'appli (lecture/écriture filtrées par RLS)
--   service_role  : fonctions serveur (ai, render, observatory)
--   anon          : rien (l'appli exige un compte)
-- =====================================================================
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on table public.docs to authenticated, service_role;
grant select on table public.render_jobs to authenticated;
grant select, insert, update, delete on table public.render_jobs to service_role;
revoke all on table public.docs, public.render_jobs from anon;
