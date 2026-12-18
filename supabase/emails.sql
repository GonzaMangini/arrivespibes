-- =====================================================================
--  YA ESTAMOS · Mails de los pibes
--  Correlo en Supabase > SQL Editor. SOLO AGREGA una tabla nueva (emails).
--  No toca nada de lo que ya existe. Se puede correr de nuevo.
--
--  Va aparte de "perfiles" a propósito: los perfiles los lee todo el grupo,
--  y cada mail lo ven solo su dueño y el admin.
--  ⚠️ El repo es público: no escribas mails de nadie en este archivo.
-- =====================================================================
create table if not exists public.emails (
  perfil_id  uuid primary key default auth.uid() references public.perfiles (id) on delete cascade,
  email      text not null check (char_length(email) <= 254 and email ~ '^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$'),
  created_at timestamptz not null default now()
);

revoke all on public.emails from anon, authenticated;
grant select, delete on public.emails to authenticated;
grant insert (perfil_id, email), update (perfil_id, email) on public.emails to authenticated;

alter table public.emails enable row level security;
drop policy if exists "emails_leer"    on public.emails;
drop policy if exists "emails_cargar"  on public.emails;
drop policy if exists "emails_cambiar" on public.emails;
drop policy if exists "emails_borrar"  on public.emails;
create policy "emails_leer" on public.emails for select to authenticated
  using (perfil_id = (select auth.uid()) or public.es_admin());
create policy "emails_cargar" on public.emails for insert to authenticated
  with check (public.es_miembro() and perfil_id = (select auth.uid()));
create policy "emails_cambiar" on public.emails for update to authenticated
  using (perfil_id = (select auth.uid())) with check (perfil_id = (select auth.uid()));
create policy "emails_borrar" on public.emails for delete to authenticated
  using (perfil_id = (select auth.uid()));

notify pgrst, 'reload schema';

-- Chequeo: tiene que decir "emails listo"
select 'emails listo' as resultado, count(*) as cargados from public.emails;
