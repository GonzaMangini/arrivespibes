-- =====================================================================
--  YA ESTAMOS · migración a EVENTOS + VOTACIONES unificadas
--  Correla en Supabase > SQL Editor DESPUÉS de schema.sql.
--  · No borra ninguna tabla ni ningún dato. preguntas, respuestas, asados y
--    asistencia_asado quedan como están (se borran a mano cuando confirmes).
--  · Se puede correr varias veces: lo que ya se migró no se vuelve a copiar
--    (ni siquiera si después lo borraste en la tabla nueva). Lo que se haya
--    cargado en las tablas viejas desde la última corrida, sí se copia.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. TABLAS NUEVAS
-- ---------------------------------------------------------------------

create table if not exists public.eventos (
  id           uuid primary key default gen_random_uuid(),
  tipo         text not null default 'otro'
               check (tipo in ('asado', 'joda', 'previa', 'playa', 'otro')),
  titulo       text not null check (char_length(btrim(titulo)) between 1 and 120),
  descripcion  text check (descripcion is null or char_length(descripcion) <= 500),
  fecha        timestamptz,                                   -- null = sin fecha todavía
  lugar        text check (lugar is null or char_length(lugar) <= 120),
  maps_url     text check (maps_url is null or (maps_url ~ '^https://' and char_length(maps_url) <= 500)),
  estado       text not null default 'propuesto'
               check (estado in ('propuesto', 'confirmado', 'hecho')),
  autor_id     uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  created_at   timestamptz not null default now()
);
create index if not exists eventos_fecha_idx on public.eventos (fecha);
create index if not exists eventos_autor_idx on public.eventos (autor_id);

create table if not exists public.asistencia_evento (
  evento_id   uuid not null references public.eventos (id) on delete cascade,
  perfil_id   uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  estado      text not null check (estado in ('voy', 'capaz', 'no puedo')),
  updated_at  timestamptz not null default now(),
  primary key (evento_id, perfil_id)
);
create index if not exists asistencia_evento_perfil_idx on public.asistencia_evento (perfil_id);

create table if not exists public.tareas_evento (
  id          uuid primary key default gen_random_uuid(),
  evento_id   uuid not null references public.eventos (id) on delete cascade,
  nombre      text not null check (char_length(btrim(nombre)) between 1 and 60),
  asignado_a  uuid references public.perfiles (id) on delete set null,  -- responsable final (lo elige el admin)
  created_at  timestamptz not null default now()
);
create index if not exists tareas_evento_evento_idx on public.tareas_evento (evento_id);
create unique index if not exists tareas_evento_nombre_unico on public.tareas_evento (evento_id, lower(btrim(nombre)));

-- votante = votado  ->  "se ofreció"
create table if not exists public.votos_tarea (
  tarea_id    uuid not null references public.tareas_evento (id) on delete cascade,
  votante_id  uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  votado_id   uuid not null references public.perfiles (id) on delete cascade,
  updated_at  timestamptz not null default now(),
  primary key (tarea_id, votante_id)
);
create index if not exists votos_tarea_votado_idx on public.votos_tarea (votado_id);

-- Registro de lo que ya se migró (para no duplicar ni revivir cosas borradas)
create table if not exists public.migracion_log (
  origen  text not null,
  id      uuid not null,
  primary key (origen, id)
);


-- ---------------------------------------------------------------------
-- 2. ENCUESTAS: tipo + evento_id
-- ---------------------------------------------------------------------

alter table public.encuestas add column if not exists tipo text;
alter table public.encuestas add column if not exists evento_id uuid references public.eventos (id) on delete set null;
create index if not exists encuestas_evento_idx on public.encuestas (evento_id);

-- Las preguntas viejas tienen hasta 280 caracteres: se amplía el límite (antes 200)
alter table public.encuestas drop constraint if exists encuestas_pregunta_check;
alter table public.encuestas drop constraint if exists encuestas_pregunta_largo;
alter table public.encuestas add constraint encuestas_pregunta_largo
  check (char_length(btrim(pregunta)) between 1 and 280);

-- Validación según el tipo (reemplaza la anterior, que exigía 2 a 6 opciones siempre)
--   sino     -> opciones = ["Sí","No"]
--   opciones -> 2 a 6 textos de 1 a 80 caracteres
--   amigo    -> opciones = ids de perfiles (si viene vacío, se cargan todos, ordenados por apodo)
--   libre    -> opciones = []  (las respuestas son los comentarios_encuesta)
-- votos.opcion sigue siendo la posición dentro de opciones, así que votos y validar_voto() no cambian.
create or replace function public.validar_encuesta()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  o     jsonb;
  n     int;
  v_ids jsonb;
begin
  new.pregunta := btrim(new.pregunta);
  if new.opciones is null or jsonb_typeof(new.opciones) <> 'array' then
    new.opciones := '[]'::jsonb;
  end if;

  if new.tipo is null then
    new.tipo := case
      when new.opciones = '["Sí", "No"]'::jsonb then 'sino'
      when jsonb_array_length(new.opciones) = 0 then 'libre'
      else 'opciones'
    end;
  end if;

  if tg_op = 'UPDATE' and old.tipo is not null and new.tipo <> old.tipo then
    raise exception 'No se puede cambiar el tipo de una votación ya creada';
  end if;

  if new.tipo = 'sino' then
    new.opciones := '["Sí", "No"]'::jsonb;

  elsif new.tipo = 'libre' then
    new.opciones := '[]'::jsonb;

  elsif new.tipo = 'amigo' then
    if jsonb_array_length(new.opciones) = 0 then
      select coalesce(jsonb_agg(p.id::text order by lower(p.apodo)), '[]'::jsonb)
        into v_ids from public.perfiles p;
      new.opciones := v_ids;
    end if;
    n := jsonb_array_length(new.opciones);
    if n < 2 or n > 60 then
      raise exception 'Para "elegí a un amigo" hacen falta entre 2 y 60 perfiles';
    end if;
    for o in select value from jsonb_array_elements(new.opciones) loop
      if jsonb_typeof(o) <> 'string'
         or (o #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'Opciones inválidas para "elegí a un amigo"';
      end if;
    end loop;

  else -- 'opciones'
    n := jsonb_array_length(new.opciones);
    if n < 2 or n > 6 then
      raise exception 'La votación necesita entre 2 y 6 opciones';
    end if;
    for o in select value from jsonb_array_elements(new.opciones) loop
      if jsonb_typeof(o) <> 'string' or char_length(btrim(o #>> '{}')) not between 1 and 80 then
        raise exception 'Cada opción tiene que tener entre 1 y 80 caracteres';
      end if;
    end loop;
  end if;

  return new;
end;
$$;
revoke all on function public.validar_encuesta() from public, anon, authenticated;

-- Las que ya existen: Sí/No o Opciones según lo que tengan cargado (pasa por el trigger de arriba)
update public.encuestas
   set tipo = case when opciones = '["Sí", "No"]'::jsonb then 'sino' else 'opciones' end
 where tipo is null;

alter table public.encuestas alter column tipo set not null;  -- si llega null, el trigger lo completa antes
alter table public.encuestas drop constraint if exists encuestas_tipo_check;
alter table public.encuestas add constraint encuestas_tipo_check
  check (tipo in ('sino', 'opciones', 'amigo', 'libre'));


-- ---------------------------------------------------------------------
-- 3. TRIGGERS de updated_at (la función tocar_updated_at ya existe)
-- ---------------------------------------------------------------------
drop trigger if exists asistencia_evento_updated_at on public.asistencia_evento;
create trigger asistencia_evento_updated_at before update on public.asistencia_evento
  for each row execute function public.tocar_updated_at();

drop trigger if exists votos_tarea_updated_at on public.votos_tarea;
create trigger votos_tarea_updated_at before update on public.votos_tarea
  for each row execute function public.tocar_updated_at();


-- ---------------------------------------------------------------------
-- 4. MIGRACIÓN DE DATOS (copia, no mueve: las tablas viejas quedan intactas)
--    Se conservan los mismos id, así cualquier link o referencia sigue andando.
-- ---------------------------------------------------------------------

-- 4a. preguntas -> encuestas tipo 'libre'
insert into public.encuestas (id, tipo, autor_id, pregunta, opciones, created_at)
select p.id, 'libre', p.autor_id, p.texto, '[]'::jsonb, p.created_at
from public.preguntas p
where not exists (select 1 from public.migracion_log l where l.origen = 'preguntas' and l.id = p.id)
on conflict (id) do nothing;

insert into public.migracion_log (origen, id)
select 'preguntas', p.id from public.preguntas p
on conflict do nothing;

-- 4b. respuestas -> comentarios_encuesta (en una votación libre, la respuesta de cada uno es su comentario)
insert into public.comentarios_encuesta (id, encuesta_id, autor_id, texto, created_at)
select r.id, r.pregunta_id, r.autor_id, r.texto, r.created_at
from public.respuestas r
where not exists (select 1 from public.migracion_log l where l.origen = 'respuestas' and l.id = r.id)
  and exists (select 1 from public.encuestas e where e.id = r.pregunta_id)
on conflict (id) do nothing;

insert into public.migracion_log (origen, id)
select 'respuestas', r.id from public.respuestas r
on conflict do nothing;

-- 4c. asados -> eventos tipo 'asado', estado 'confirmado'
insert into public.eventos (id, tipo, titulo, descripcion, fecha, lugar, estado, autor_id, created_at)
select a.id, 'asado', 'Asado', nullif(btrim(a.nota), ''), a.fecha, a.lugar, 'confirmado',
       a.organizador_id, a.created_at
from public.asados a
where not exists (select 1 from public.migracion_log l where l.origen = 'asados' and l.id = a.id)
on conflict (id) do nothing;

insert into public.migracion_log (origen, id)
select 'asados', a.id from public.asados a
on conflict do nothing;

-- 4d. asistencia_asado -> asistencia_evento (la clave es compuesta: se registra con un id derivado)
insert into public.asistencia_evento (evento_id, perfil_id, estado, updated_at)
select x.asado_id, x.perfil_id, x.estado, x.updated_at
from public.asistencia_asado x
where not exists (
        select 1 from public.migracion_log l
        where l.origen = 'asistencia_asado'
          and l.id = md5(x.asado_id::text || ':' || x.perfil_id::text)::uuid)
  and exists (select 1 from public.eventos e where e.id = x.asado_id)
on conflict (evento_id, perfil_id) do nothing;

insert into public.migracion_log (origen, id)
select 'asistencia_asado', md5(x.asado_id::text || ':' || x.perfil_id::text)::uuid
from public.asistencia_asado x
on conflict do nothing;


-- ---------------------------------------------------------------------
-- 5. PERMISOS
-- ---------------------------------------------------------------------
revoke all on public.eventos, public.asistencia_evento, public.tareas_evento,
              public.votos_tarea, public.migracion_log
  from anon, authenticated;
grant select, insert, update, delete
  on public.eventos, public.asistencia_evento, public.tareas_evento, public.votos_tarea
  to authenticated;
-- migracion_log: sin grants (solo se usa desde este script)


-- ---------------------------------------------------------------------
-- 6. RLS
--    leer: cualquier miembro (es_miembro)
--    eventos, tareas_evento (y encuestas, que ya estaba así): crea/edita/borra solo el admin
--    asistencias y votos de tarea: cada uno los suyos
-- ---------------------------------------------------------------------
alter table public.eventos           enable row level security;
alter table public.asistencia_evento enable row level security;
alter table public.tareas_evento     enable row level security;
alter table public.votos_tarea       enable row level security;
alter table public.migracion_log     enable row level security;  -- sin policies = cerrada

-- eventos
drop policy if exists "eventos_leer"   on public.eventos;
drop policy if exists "eventos_crear"  on public.eventos;
drop policy if exists "eventos_editar" on public.eventos;
drop policy if exists "eventos_borrar" on public.eventos;
create policy "eventos_leer" on public.eventos for select to authenticated
  using (public.es_miembro());
create policy "eventos_crear" on public.eventos for insert to authenticated
  with check (public.es_admin() and autor_id = (select auth.uid()));
create policy "eventos_editar" on public.eventos for update to authenticated
  using (public.es_admin()) with check (public.es_admin());
create policy "eventos_borrar" on public.eventos for delete to authenticated
  using (public.es_admin());

-- asistencia_evento
drop policy if exists "asistencia_evento_leer"   on public.asistencia_evento;
drop policy if exists "asistencia_evento_crear"  on public.asistencia_evento;
drop policy if exists "asistencia_evento_editar" on public.asistencia_evento;
drop policy if exists "asistencia_evento_borrar" on public.asistencia_evento;
create policy "asistencia_evento_leer" on public.asistencia_evento for select to authenticated
  using (public.es_miembro());
create policy "asistencia_evento_crear" on public.asistencia_evento for insert to authenticated
  with check (public.es_miembro() and perfil_id = (select auth.uid()));
create policy "asistencia_evento_editar" on public.asistencia_evento for update to authenticated
  using (perfil_id = (select auth.uid())) with check (perfil_id = (select auth.uid()));
create policy "asistencia_evento_borrar" on public.asistencia_evento for delete to authenticated
  using (perfil_id = (select auth.uid()));

-- tareas_evento (incluye elegir el responsable final: asignado_a)
drop policy if exists "tareas_leer"   on public.tareas_evento;
drop policy if exists "tareas_crear"  on public.tareas_evento;
drop policy if exists "tareas_editar" on public.tareas_evento;
drop policy if exists "tareas_borrar" on public.tareas_evento;
create policy "tareas_leer" on public.tareas_evento for select to authenticated
  using (public.es_miembro());
create policy "tareas_crear" on public.tareas_evento for insert to authenticated
  with check (public.es_admin());
create policy "tareas_editar" on public.tareas_evento for update to authenticated
  using (public.es_admin()) with check (public.es_admin());
create policy "tareas_borrar" on public.tareas_evento for delete to authenticated
  using (public.es_admin());

-- votos_tarea ("yo me encargo" = votarse a uno mismo)
drop policy if exists "votos_tarea_leer"   on public.votos_tarea;
drop policy if exists "votos_tarea_crear"  on public.votos_tarea;
drop policy if exists "votos_tarea_editar" on public.votos_tarea;
drop policy if exists "votos_tarea_borrar" on public.votos_tarea;
create policy "votos_tarea_leer" on public.votos_tarea for select to authenticated
  using (public.es_miembro());
create policy "votos_tarea_crear" on public.votos_tarea for insert to authenticated
  with check (public.es_miembro() and votante_id = (select auth.uid()));
create policy "votos_tarea_editar" on public.votos_tarea for update to authenticated
  using (votante_id = (select auth.uid())) with check (votante_id = (select auth.uid()));
create policy "votos_tarea_borrar" on public.votos_tarea for delete to authenticated
  using (votante_id = (select auth.uid()));


-- ---------------------------------------------------------------------
-- 7. REALTIME
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['eventos', 'asistencia_evento', 'tareas_evento', 'votos_tarea'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- 8. CHEQUEO: cuánto hay en las tablas viejas y en las nuevas
-- ---------------------------------------------------------------------
select 'preguntas (viejas)'          as que, count(*) from public.preguntas
union all select 'encuestas tipo libre',  count(*) from public.encuestas where tipo = 'libre'
union all select 'encuestas sino/opciones', count(*) from public.encuestas where tipo in ('sino', 'opciones')
union all select 'respuestas (viejas)',   count(*) from public.respuestas
union all select 'comentarios_encuesta',  count(*) from public.comentarios_encuesta
union all select 'asados (viejos)',       count(*) from public.asados
union all select 'eventos',               count(*) from public.eventos
union all select 'asistencia_asado (vieja)', count(*) from public.asistencia_asado
union all select 'asistencia_evento',     count(*) from public.asistencia_evento;
