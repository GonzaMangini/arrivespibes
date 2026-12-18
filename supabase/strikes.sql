-- =====================================================================
--  YA ESTAMOS · Strikes
--  Correlo en Supabase > SQL Editor. SOLO AGREGA una tabla nueva (strikes)
--  y una función. No toca nada de lo que ya existe. Se puede correr de nuevo.
--
--  Cada 3 strikes sin saldar = 1 prenda. Cuando la cumple, esos 3 quedan
--  saldados (siguen en el historial, pero no cuentan).
-- =====================================================================
create table if not exists public.strikes (
  id         uuid primary key default gen_random_uuid(),
  perfil_id  uuid not null references public.perfiles (id) on delete cascade,
  motivo     text not null check (char_length(btrim(motivo)) between 1 and 140),
  dia        date not null default ((now() at time zone 'America/Argentina/Buenos_Aires')::date),
  autor_id   uuid default auth.uid() references public.perfiles (id) on delete set null,
  saldado_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists strikes_perfil on public.strikes (perfil_id);

revoke all on public.strikes from anon, authenticated;
grant select, delete on public.strikes to authenticated;
grant insert (perfil_id, motivo, dia) on public.strikes to authenticated;

-- Todo el grupo los ve; solo el admin los pone y los saca
alter table public.strikes enable row level security;
drop policy if exists "strikes_leer"   on public.strikes;
drop policy if exists "strikes_poner"  on public.strikes;
drop policy if exists "strikes_borrar" on public.strikes;
create policy "strikes_leer" on public.strikes for select to authenticated
  using (public.es_miembro());
create policy "strikes_poner" on public.strikes for insert to authenticated
  with check (public.es_admin() and dia <= ((now() at time zone 'America/Argentina/Buenos_Aires')::date));
create policy "strikes_borrar" on public.strikes for delete to authenticated
  using (public.es_admin());

-- "Cumplió la prenda": salda los 3 strikes más viejos. Solo admin.
create or replace function public.cumplir_prenda(quien uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ids uuid[];
begin
  if not public.es_admin() then
    raise exception 'Solo el admin puede hacer esto';
  end if;
  perform 1 from public.perfiles where id = quien for update;  -- un doble toque no salda 6
  select array_agg(s.id) into ids
  from (select id from public.strikes
        where perfil_id = quien and saldado_at is null
        order by dia, created_at limit 3) s;
  if coalesce(array_length(ids, 1), 0) < 3 then
    raise exception 'Todavía no llegó a 3 strikes';
  end if;
  update public.strikes set saldado_at = now() where id = any (ids);
end;
$$;
revoke all on function public.cumplir_prenda(uuid) from public, anon;
grant execute on function public.cumplir_prenda(uuid) to authenticated;

-- Realtime: aparecen solos en el celu de todos
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'strikes') then
    alter publication supabase_realtime add table public.strikes;
  end if;
end;
$$;

notify pgrst, 'reload schema';

-- Chequeo: tiene que decir "strikes listo"
select 'strikes listo' as resultado, count(*) as cargados from public.strikes;
