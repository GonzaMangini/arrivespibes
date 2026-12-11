-- =====================================================================
--  YA ESTAMOS · esquema de Supabase
--  Pegalo ENTERO en Supabase > SQL Editor > New query y dale "Run".
--  Se puede volver a correr sin romper nada (es idempotente).
--  El código del grupo NO está acá: se carga aparte (ver SETUP.md, paso e).
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. TABLAS
-- ---------------------------------------------------------------------

-- Perfiles: uno por usuario de Google que entró con el código del grupo
create table if not exists public.perfiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  apodo       text not null check (char_length(btrim(apodo)) between 1 and 24),
  emoji       text check (emoji is null or char_length(emoji) between 1 and 16),
  avatar_url  text,
  es_admin    boolean not null default false,  -- el admin crea encuestas, preguntas y asados
  created_at  timestamptz not null default now()
);
-- Por si la tabla ya existía de antes
alter table public.perfiles add column if not exists es_admin boolean not null default false;
-- Dos personas no pueden tener el mismo apodo (sin importar mayúsculas)
create unique index if not exists perfiles_apodo_unico on public.perfiles (lower(btrim(apodo)));

-- Config del grupo: una sola fila. RLS activado y SIN policies => nadie la lee desde el cliente.
create table if not exists public.config_grupo (
  id                 boolean primary key default true check (id),  -- fuerza una única fila
  codigo_invitacion  text not null check (char_length(btrim(codigo_invitacion)) >= 4)
);

-- Intentos fallidos del código (para frenar a alguien que pruebe códigos a lo bruto)
create table if not exists public.intentos_codigo (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists intentos_codigo_user_idx on public.intentos_codigo (user_id, created_at);

-- Encuestas (las opciones van como array JSON de textos: ["Sí","No","Capaz"])
create table if not exists public.encuestas (
  id          uuid primary key default gen_random_uuid(),
  autor_id    uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  pregunta    text not null check (char_length(btrim(pregunta)) between 1 and 200),
  opciones    jsonb not null check (jsonb_typeof(opciones) = 'array'),
  cierra_el   timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists encuestas_created_idx on public.encuestas (created_at desc);
create index if not exists encuestas_autor_idx on public.encuestas (autor_id);

-- Votos: un voto por persona por encuesta (PK compuesta). Cambiar el voto = update/upsert.
create table if not exists public.votos (
  encuesta_id  uuid not null references public.encuestas (id) on delete cascade,
  perfil_id    uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  opcion       int  not null check (opcion >= 0),  -- índice dentro de encuestas.opciones
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (encuesta_id, perfil_id)
);
create index if not exists votos_perfil_idx on public.votos (perfil_id);

-- Opiniones (comentarios) en cada encuesta
create table if not exists public.comentarios_encuesta (
  id           uuid primary key default gen_random_uuid(),
  encuesta_id  uuid not null references public.encuestas (id) on delete cascade,
  autor_id     uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  texto        text not null check (char_length(btrim(texto)) between 1 and 500),
  created_at   timestamptz not null default now()
);
create index if not exists comentarios_encuesta_idx on public.comentarios_encuesta (encuesta_id, created_at);
create index if not exists comentarios_autor_idx on public.comentarios_encuesta (autor_id);

-- Muro de preguntas
create table if not exists public.preguntas (
  id          uuid primary key default gen_random_uuid(),
  autor_id    uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  texto       text not null check (char_length(btrim(texto)) between 1 and 280),
  created_at  timestamptz not null default now()
);
create index if not exists preguntas_created_idx on public.preguntas (created_at desc);
create index if not exists preguntas_autor_idx on public.preguntas (autor_id);

create table if not exists public.respuestas (
  id           uuid primary key default gen_random_uuid(),
  pregunta_id  uuid not null references public.preguntas (id) on delete cascade,
  autor_id     uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  texto        text not null check (char_length(btrim(texto)) between 1 and 500),
  created_at   timestamptz not null default now()
);
create index if not exists respuestas_pregunta_idx on public.respuestas (pregunta_id, created_at);
create index if not exists respuestas_autor_idx on public.respuestas (autor_id);

-- Asados
create table if not exists public.asados (
  id              uuid primary key default gen_random_uuid(),
  organizador_id  uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  fecha           timestamptz not null,
  lugar           text not null check (char_length(btrim(lugar)) between 1 and 120),
  nota            text check (nota is null or char_length(nota) <= 500),
  created_at      timestamptz not null default now()
);
create index if not exists asados_fecha_idx on public.asados (fecha);
create index if not exists asados_organizador_idx on public.asados (organizador_id);

create table if not exists public.asistencia_asado (
  asado_id    uuid not null references public.asados (id) on delete cascade,
  perfil_id   uuid not null default auth.uid() references public.perfiles (id) on delete cascade,
  estado      text not null check (estado in ('voy', 'no puedo', 'capaz')),
  updated_at  timestamptz not null default now(),
  primary key (asado_id, perfil_id)
);
create index if not exists asistencia_perfil_idx on public.asistencia_asado (perfil_id);


-- ---------------------------------------------------------------------
-- 2. FUNCIONES
-- ---------------------------------------------------------------------

-- ¿El usuario logueado tiene perfil? (security definer para no entrar en loop con la RLS de perfiles)
create or replace function public.es_miembro()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.perfiles where id = (select auth.uid()));
$$;

-- ¿El usuario logueado es admin? (es_admin solo se cambia desde el SQL Editor)
create or replace function public.es_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.es_admin from public.perfiles p where p.id = (select auth.uid())), false);
$$;

-- Entrar al grupo: valida el código EN EL SERVIDOR y crea el perfil.
-- Devuelve {ok:true, perfil:{...}} o {ok:false, error:'...'}.
-- (Devuelve el error en vez de tirar excepción para que el intento fallido quede guardado.)
create or replace function public.unirse_al_grupo(codigo text, apodo text, emoji text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  c_max_fallos constant int := 5;   -- intentos fallidos permitidos…
  v_uid     uuid := auth.uid();
  v_codigo  text := lower(btrim(coalesce(unirse_al_grupo.codigo, '')));
  v_apodo   text := regexp_replace(btrim(coalesce(unirse_al_grupo.apodo, '')), '\s+', ' ', 'g');
  v_emoji   text := nullif(btrim(coalesce(unirse_al_grupo.emoji, '')), '');
  v_avatar  text;
  v_fallos  int;
  v_perfil  public.perfiles;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'no_logueado');
  end if;

  -- Serializa llamadas del mismo usuario (evita saltear el límite mandando muchas a la vez)
  perform pg_advisory_xact_lock(hashtext('unirse_al_grupo:' || v_uid::text));

  -- Si ya tiene perfil, no hace nada
  select * into v_perfil from public.perfiles p where p.id = v_uid;
  if found then
    return jsonb_build_object('ok', true, 'perfil', to_jsonb(v_perfil));
  end if;

  -- …por cada 15 minutos
  select count(*) into v_fallos
  from public.intentos_codigo i
  where i.user_id = v_uid and i.created_at > now() - interval '15 minutes';
  if v_fallos >= c_max_fallos then
    return jsonb_build_object('ok', false, 'error', 'demasiados_intentos');
  end if;

  if not exists (select 1 from public.config_grupo) then
    return jsonb_build_object('ok', false, 'error', 'sin_codigo');
  end if;

  if v_codigo = '' or not exists (
    select 1 from public.config_grupo g where lower(btrim(g.codigo_invitacion)) = v_codigo
  ) then
    insert into public.intentos_codigo (user_id) values (v_uid);
    return jsonb_build_object('ok', false, 'error', 'codigo_incorrecto',
                              'restantes', c_max_fallos - v_fallos - 1);
  end if;

  if char_length(v_apodo) not between 1 and 24 then
    return jsonb_build_object('ok', false, 'error', 'apodo_invalido');
  end if;
  if v_emoji is not null and char_length(v_emoji) > 16 then
    return jsonb_build_object('ok', false, 'error', 'emoji_invalido');
  end if;
  if exists (select 1 from public.perfiles p where lower(btrim(p.apodo)) = lower(v_apodo)) then
    return jsonb_build_object('ok', false, 'error', 'apodo_repetido');
  end if;

  -- La foto de Google se toma del lado del servidor (no se confía en el cliente)
  select coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture')
    into v_avatar
  from auth.users u where u.id = v_uid;

  begin
    insert into public.perfiles (id, apodo, emoji, avatar_url)
    values (v_uid, v_apodo, v_emoji, v_avatar)
    returning * into v_perfil;
  exception when unique_violation then
    select * into v_perfil from public.perfiles p where p.id = v_uid;
    if found then
      return jsonb_build_object('ok', true, 'perfil', to_jsonb(v_perfil));
    end if;
    return jsonb_build_object('ok', false, 'error', 'apodo_repetido');
  end;

  delete from public.intentos_codigo i where i.user_id = v_uid;
  return jsonb_build_object('ok', true, 'perfil', to_jsonb(v_perfil));
end;
$$;

-- updated_at automático
create or replace function public.tocar_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Validar opciones de una encuesta: 2 a 6 textos de 1 a 80 caracteres
create or replace function public.validar_encuesta()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  o jsonb;
begin
  new.pregunta := btrim(new.pregunta);
  if jsonb_typeof(new.opciones) <> 'array'
     or jsonb_array_length(new.opciones) not between 2 and 6 then
    raise exception 'La encuesta necesita entre 2 y 6 opciones';
  end if;
  for o in select value from jsonb_array_elements(new.opciones) loop
    if jsonb_typeof(o) <> 'string' or char_length(btrim(o #>> '{}')) not between 1 and 80 then
      raise exception 'Cada opción tiene que tener entre 1 y 80 caracteres';
    end if;
  end loop;
  return new;
end;
$$;

-- Validar un voto: opción existente y encuesta abierta
create or replace function public.validar_voto()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_opciones jsonb;
  v_cierra   timestamptz;
begin
  select e.opciones, e.cierra_el into v_opciones, v_cierra
  from public.encuestas e where e.id = new.encuesta_id;
  if v_opciones is null then
    raise exception 'La encuesta no existe';
  end if;
  if new.opcion < 0 or new.opcion >= jsonb_array_length(v_opciones) then
    raise exception 'Esa opción no existe';
  end if;
  if v_cierra is not null and v_cierra <= now() then
    raise exception 'La encuesta ya cerró';
  end if;
  return new;
end;
$$;


-- ---------------------------------------------------------------------
-- 3. TRIGGERS
-- ---------------------------------------------------------------------
drop trigger if exists encuestas_validar on public.encuestas;
create trigger encuestas_validar before insert or update on public.encuestas
  for each row execute function public.validar_encuesta();

drop trigger if exists votos_validar on public.votos;
create trigger votos_validar before insert or update on public.votos
  for each row execute function public.validar_voto();

drop trigger if exists votos_updated_at on public.votos;
create trigger votos_updated_at before update on public.votos
  for each row execute function public.tocar_updated_at();

drop trigger if exists asistencia_updated_at on public.asistencia_asado;
create trigger asistencia_updated_at before update on public.asistencia_asado
  for each row execute function public.tocar_updated_at();


-- ---------------------------------------------------------------------
-- 4. PERMISOS (grants) — anon no toca nada; authenticated solo lo necesario
-- ---------------------------------------------------------------------
revoke all on public.perfiles, public.config_grupo, public.intentos_codigo,
              public.encuestas, public.votos, public.preguntas, public.respuestas,
              public.asados, public.asistencia_asado, public.comentarios_encuesta
  from anon, authenticated;

-- config_grupo e intentos_codigo: ningún grant. Solo las usa la función security definer.
grant select, delete on public.perfiles to authenticated;          -- insert solo vía RPC
grant update (apodo, emoji, avatar_url) on public.perfiles to authenticated;
grant select, insert, update, delete on public.encuestas, public.votos, public.preguntas,
  public.respuestas, public.asados, public.asistencia_asado to authenticated;
grant select, insert, delete on public.comentarios_encuesta to authenticated;

revoke all on function public.es_miembro() from public, anon;
grant execute on function public.es_miembro() to authenticated;
revoke all on function public.es_admin() from public, anon;
grant execute on function public.es_admin() to authenticated;
revoke all on function public.unirse_al_grupo(text, text, text) from public, anon;
grant execute on function public.unirse_al_grupo(text, text, text) to authenticated;
revoke all on function public.tocar_updated_at(), public.validar_encuesta(), public.validar_voto()
  from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- 5. RLS — activado en TODAS las tablas
-- ---------------------------------------------------------------------
alter table public.perfiles          enable row level security;
alter table public.config_grupo      enable row level security;  -- sin policies = cerrada
alter table public.intentos_codigo   enable row level security;  -- sin policies = cerrada
alter table public.encuestas         enable row level security;
alter table public.votos             enable row level security;
alter table public.preguntas         enable row level security;
alter table public.respuestas        enable row level security;
alter table public.asados            enable row level security;
alter table public.asistencia_asado  enable row level security;
alter table public.comentarios_encuesta enable row level security;

-- perfiles
drop policy if exists "perfiles_leer"   on public.perfiles;
drop policy if exists "perfiles_editar" on public.perfiles;
drop policy if exists "perfiles_borrar" on public.perfiles;
create policy "perfiles_leer" on public.perfiles for select to authenticated
  using (public.es_miembro());
create policy "perfiles_editar" on public.perfiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "perfiles_borrar" on public.perfiles for delete to authenticated
  using (id = (select auth.uid()));

-- encuestas
drop policy if exists "encuestas_leer"   on public.encuestas;
drop policy if exists "encuestas_crear"  on public.encuestas;
drop policy if exists "encuestas_editar" on public.encuestas;
drop policy if exists "encuestas_borrar" on public.encuestas;
create policy "encuestas_leer" on public.encuestas for select to authenticated
  using (public.es_miembro());
-- solo el admin crea, edita y borra
create policy "encuestas_crear" on public.encuestas for insert to authenticated
  with check (public.es_admin() and autor_id = (select auth.uid()));
create policy "encuestas_editar" on public.encuestas for update to authenticated
  using (public.es_admin()) with check (public.es_admin());
create policy "encuestas_borrar" on public.encuestas for delete to authenticated
  using (public.es_admin());

-- votos
drop policy if exists "votos_leer"   on public.votos;
drop policy if exists "votos_crear"  on public.votos;
drop policy if exists "votos_editar" on public.votos;
drop policy if exists "votos_borrar" on public.votos;
create policy "votos_leer" on public.votos for select to authenticated
  using (public.es_miembro());
create policy "votos_crear" on public.votos for insert to authenticated
  with check (public.es_miembro() and perfil_id = (select auth.uid()));
create policy "votos_editar" on public.votos for update to authenticated
  using (perfil_id = (select auth.uid())) with check (perfil_id = (select auth.uid()));
create policy "votos_borrar" on public.votos for delete to authenticated
  using (perfil_id = (select auth.uid()));

-- preguntas
drop policy if exists "preguntas_leer"   on public.preguntas;
drop policy if exists "preguntas_crear"  on public.preguntas;
drop policy if exists "preguntas_editar" on public.preguntas;
drop policy if exists "preguntas_borrar" on public.preguntas;
create policy "preguntas_leer" on public.preguntas for select to authenticated
  using (public.es_miembro());
-- solo el admin crea, edita y borra
create policy "preguntas_crear" on public.preguntas for insert to authenticated
  with check (public.es_admin() and autor_id = (select auth.uid()));
create policy "preguntas_editar" on public.preguntas for update to authenticated
  using (public.es_admin()) with check (public.es_admin());
create policy "preguntas_borrar" on public.preguntas for delete to authenticated
  using (public.es_admin());

-- respuestas
drop policy if exists "respuestas_leer"   on public.respuestas;
drop policy if exists "respuestas_crear"  on public.respuestas;
drop policy if exists "respuestas_editar" on public.respuestas;
drop policy if exists "respuestas_borrar" on public.respuestas;
create policy "respuestas_leer" on public.respuestas for select to authenticated
  using (public.es_miembro());
create policy "respuestas_crear" on public.respuestas for insert to authenticated
  with check (public.es_miembro() and autor_id = (select auth.uid()));
create policy "respuestas_editar" on public.respuestas for update to authenticated
  using (autor_id = (select auth.uid())) with check (autor_id = (select auth.uid()));
create policy "respuestas_borrar" on public.respuestas for delete to authenticated
  using (autor_id = (select auth.uid()) or public.es_admin());

-- comentarios_encuesta (opiniones): todos opinan, cada uno borra lo suyo, el admin modera
drop policy if exists "comentarios_leer"   on public.comentarios_encuesta;
drop policy if exists "comentarios_crear"  on public.comentarios_encuesta;
drop policy if exists "comentarios_borrar" on public.comentarios_encuesta;
create policy "comentarios_leer" on public.comentarios_encuesta for select to authenticated
  using (public.es_miembro());
create policy "comentarios_crear" on public.comentarios_encuesta for insert to authenticated
  with check (public.es_miembro() and autor_id = (select auth.uid()));
create policy "comentarios_borrar" on public.comentarios_encuesta for delete to authenticated
  using (autor_id = (select auth.uid()) or public.es_admin());

-- asados
drop policy if exists "asados_leer"   on public.asados;
drop policy if exists "asados_crear"  on public.asados;
drop policy if exists "asados_editar" on public.asados;
drop policy if exists "asados_borrar" on public.asados;
create policy "asados_leer" on public.asados for select to authenticated
  using (public.es_miembro());
-- solo el admin crea, edita y borra
create policy "asados_crear" on public.asados for insert to authenticated
  with check (public.es_admin() and organizador_id = (select auth.uid()));
create policy "asados_editar" on public.asados for update to authenticated
  using (public.es_admin()) with check (public.es_admin());
create policy "asados_borrar" on public.asados for delete to authenticated
  using (public.es_admin());

-- asistencia_asado
drop policy if exists "asistencia_leer"   on public.asistencia_asado;
drop policy if exists "asistencia_crear"  on public.asistencia_asado;
drop policy if exists "asistencia_editar" on public.asistencia_asado;
drop policy if exists "asistencia_borrar" on public.asistencia_asado;
create policy "asistencia_leer" on public.asistencia_asado for select to authenticated
  using (public.es_miembro());
create policy "asistencia_crear" on public.asistencia_asado for insert to authenticated
  with check (public.es_miembro() and perfil_id = (select auth.uid()));
create policy "asistencia_editar" on public.asistencia_asado for update to authenticated
  using (perfil_id = (select auth.uid())) with check (perfil_id = (select auth.uid()));
create policy "asistencia_borrar" on public.asistencia_asado for delete to authenticated
  using (perfil_id = (select auth.uid()));


-- ---------------------------------------------------------------------
-- 6. REALTIME (respeta RLS: solo les llegan cambios a los miembros)
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['perfiles', 'encuestas', 'votos', 'preguntas', 'respuestas',
                             'asados', 'asistencia_asado', 'comentarios_encuesta'] loop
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
-- 7. HACERTE ADMIN (una sola vez, DESPUÉS de haber entrado a la web con el código)
--    Descomentá la línea, poné tu apodo tal cual lo elegiste y correla sola:
-- ---------------------------------------------------------------------
-- update public.perfiles set es_admin = true where lower(apodo) = lower('Gonza');
