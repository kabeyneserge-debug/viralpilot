-- =====================================================================
-- ViralPilot — veille automatique chaque lundi à 5 h 17 (heure de Paris en hiver = 4 h 17 UTC)
-- Prérequis : Database › Extensions › activer « pg_cron » et « pg_net ».
-- Remplace VOTRE-PROJET par l'identifiant de ton projet Supabase
-- et VOTRE_CRON_SECRET par la valeur du secret CRON_SECRET.
-- =====================================================================
select cron.schedule(
  'viralpilot-veille-hebdo',
  '17 4 * * 1',
  $$
  select net.http_post(
    url     := 'https://VOTRE-PROJET.supabase.co/functions/v1/observatory',
    headers := '{"Content-Type":"application/json","x-cron-secret":"VOTRE_CRON_SECRET"}'::jsonb,
    body    := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
  $$
);
-- Pour lancer la veille tout de suite (test) : exécute seulement le bloc « select net.http_post(...) ».
-- Pour l'arrêter : select cron.unschedule('viralpilot-veille-hebdo');
