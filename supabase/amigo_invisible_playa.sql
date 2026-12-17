-- =====================================================================
--  YA ESTAMOS · Amigo invisible + Días de playa
--  Correlo en Supabase > SQL Editor. SOLO AGREGA tablas nuevas:
--  no toca encuestas, preguntas, asados, perfiles ni el login.
--  Se puede correr de nuevo sin problema: el sorteo se hace UNA sola vez.
--
--  ⚠️ NO abras la tabla "amigo_invisible" en el Table Editor: ahí se ven
--     todas las parejas. Desde la web cada uno ve solo a quién le regala.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. AMIGO INVISIBLE
-- ---------------------------------------------------------------------
create table if not exists public.amigo_invisible (
  regala_id  uuid primary key references public.perfiles (id) on delete cascade,
  recibe_id  uuid not null unique references public.perfiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (regala_id <> recibe_id)
);

revoke all on public.amigo_invisible from anon, authenticated;
grant select on public.amigo_invisible to authenticated;   -- nadie crea ni cambia desde la web

alter table public.amigo_invisible enable row level security;
drop policy if exists "amigo_invisible_solo_el_mio" on public.amigo_invisible;
create policy "amigo_invisible_solo_el_mio" on public.amigo_invisible for select to authenticated
  using (regala_id = (select auth.uid()));   -- cada uno ve SOLO su fila (ni el admin ve las otras)

-- El sorteo: entran las 19 cuentas de la web (las @ya-estamos.app, no las viejas de Google).
-- Se mezclan al azar y cada uno le regala al siguiente de la ronda:
-- nadie se regala a sí mismo y no hay parejas que se regalen entre sí.
do $$
declare
  ids uuid[];
  n   int;
begin
  if exists (select 1 from public.amigo_invisible) then
    raise notice 'El sorteo ya estaba hecho: no se toca.';
    return;
  end if;

  select array_agg(p.id order by random()) into ids
  from public.perfiles p
  join auth.users u on u.id = p.id
  where u.email like '%@ya-estamos.app';

  n := coalesce(array_length(ids, 1), 0);
  if n < 3 then
    raise exception 'Hacen falta al menos 3 participantes (hay %)', n;
  end if;

  insert into public.amigo_invisible (regala_id, recibe_id)
  select ids[i], ids[(i % n) + 1]
  from generate_series(1, n) as i;
end;
$$;


-- ---------------------------------------------------------------------
-- 2. DÍAS DE PLAYA (cada uno marca los días que fue)
-- ---------------------------------------------------------------------
create table if not exists public.dias_playa (
  perfil_id  uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  dia        date not null default ((now() at time zone 'America/Argentina/Buenos_Aires')::date),
  created_at timestamptz not null default now(),
  primary key (perfil_id, dia),
  check (dia >= date '2026-12-01')
);

revoke all on public.dias_playa from anon, authenticated;
grant select, insert, delete on public.dias_playa to authenticated;

alter table public.dias_playa enable row level security;
drop policy if exists "dias_playa_leer"   on public.dias_playa;
drop policy if exists "dias_playa_marcar" on public.dias_playa;
drop policy if exists "dias_playa_borrar" on public.dias_playa;
create policy "dias_playa_leer" on public.dias_playa for select to authenticated
  using (public.es_miembro());
create policy "dias_playa_marcar" on public.dias_playa for insert to authenticated
  with check (
    public.es_miembro()
    and perfil_id = (select auth.uid())
    and dia <= ((now() at time zone 'America/Argentina/Buenos_Aires')::date)   -- no se marcan días futuros
  );
create policy "dias_playa_borrar" on public.dias_playa for delete to authenticated
  using (perfil_id = (select auth.uid()));

-- Realtime: el ranking se actualiza solo
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dias_playa') then
    alter publication supabase_realtime add table public.dias_playa;
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- 3. CHEQUEO (no muestra las parejas)
--    Tiene que dar: participantes 19, reciben 19, a_si_mismos 0
-- ---------------------------------------------------------------------
notify pgrst, 'reload schema';   -- que la web vea las tablas nuevas enseguida

select count(*)                                          as participantes,
       count(distinct recibe_id)                         as reciben,
       count(*) filter (where regala_id = recibe_id)     as a_si_mismos
from public.amigo_invisible;
