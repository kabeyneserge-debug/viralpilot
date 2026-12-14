-- =====================================================================
-- ViralPilot — administrateur automatique
-- L'e-mail placé dans le secret GitHub ADMIN_EMAIL devient administrateur
-- dès que le compte est créé dans l'appli (ou tout de suite s'il existe déjà).
-- La table des e-mails n'est lisible par personne depuis l'appli.
-- =====================================================================
create table if not exists public.vp_admin_emails (email text primary key);
alter table public.vp_admin_emails enable row level security;
revoke all on public.vp_admin_emails from anon, authenticated;

create or replace function public.vp_auto_admin()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.vp_admin_emails where lower(email) = lower(new.email)) then
    insert into public.docs (path, parent, id, data)
    values ('roles/' || new.id::text, 'roles', new.id::text, jsonb_build_object('role', 'ADMIN', 'updated', extract(epoch from now()) * 1000))
    on conflict (path) do update set data = excluded.data, updated_at = now();
  end if;
  return new;
end;
$$;
revoke execute on function public.vp_auto_admin() from public, anon, authenticated;

drop trigger if exists vp_auto_admin on auth.users;
create trigger vp_auto_admin after insert on auth.users
  for each row execute function public.vp_auto_admin();
