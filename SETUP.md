# YA ESTAMOS · Configuración (parte 1: login y perfiles)

Lo que hay que hacer a mano, una sola vez. En los ejemplos:

- **Local:** `http://localhost:3000` (lo que levanta `npx serve -l 3000`)
- **Producción:** `https://TU-APP.vercel.app`. Reemplazalo por tu dominio real de Vercel (y si tenés un dominio propio, agregalo también donde diga Vercel).

---

## a) Crear el proyecto en Supabase y correr el SQL

1. Entrá a <https://supabase.com/dashboard> → **New project**. Elegí una región cercana (São Paulo, `sa-east-1`) y guardá la contraseña de la base en algún lado.
2. Cuando termine de crearse: **SQL Editor** → **New query**.
3. Pegá **todo** el contenido de `supabase/schema.sql` y dale **Run**. Tiene que decir *Success. No rows returned*.
   - Se puede volver a correr sin problema si después cambia algo.
4. Copiá los datos públicos en `js/config.js`:
   - **Project Settings → Data API** (o **API**): la **Project URL** → `SUPABASE_URL`
   - **Project Settings → API Keys**: la **anon public** key (o la **publishable key**, `sb_publishable_…`; cualquiera de las dos sirve) → `SUPABASE_ANON_KEY`
   - ⚠️ **Nunca** pongas la `service_role` ni la `secret` key en `js/config.js`.

```js
// js/config.js
export const SUPABASE_URL = "https://abcdefghijklm.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOi…";
```

## b) Credenciales OAuth en Google Cloud Console

1. Entrá a <https://console.cloud.google.com> → arriba, selector de proyecto → **New project** (ej: "Ya Estamos").
2. Menú → **APIs & Services → OAuth consent screen** (en la consola nueva se llama **Google Auth Platform**):
   - **Branding / App information:** nombre "YA ESTAMOS", tu mail como *support email* y como *developer contact*.
   - **Audience / User type:** **External**.
   - **Data access / Scopes:** solo los básicos (`openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`). No hace falta agregar nada más.
   - **Publishing status:** tocá **Publish app** (pasala a *In production*). Si la dejás en *Testing*, solo pueden entrar las cuentas que cargues a mano como *test users*. Con los scopes básicos **no** necesita verificación de Google.
3. **Clients** (o **Credentials → Create credentials → OAuth client ID**):
   - **Application type:** *Web application*. Nombre: "Supabase".
   - **Authorized JavaScript origins:**
     - `http://localhost:3000`
     - `https://TU-APP.vercel.app`
   - **Authorized redirect URIs:** **una sola**, la de Supabase (la copiás en el paso c):
     - `https://TU-PROYECTO.supabase.co/auth/v1/callback`
   - **Create** → copiá el **Client ID** y el **Client Secret**.

## c) Activar Google en Supabase

1. Supabase → **Authentication → Sign In / Providers** (o **Providers**) → **Google** → **Enable**.
2. Pegá el **Client ID** y el **Client Secret** del paso b.
3. Ahí mismo vas a ver la **Callback URL (for OAuth)**: `https://TU-PROYECTO.supabase.co/auth/v1/callback`. Es la que va en *Authorized redirect URIs* de Google (paso b.3). Si no la pusiste, volvé y agregala.
4. **Save**.
5. En **Authentication → Sign In / Providers → User Signups**, que esté activado **Allow new users to sign up** (viene activado). Igual nadie entra al grupo sin el código.

## d) Site URL y Redirect URLs

Supabase → **Authentication → URL Configuration**:

| Campo | Valor |
|---|---|
| **Site URL** | `https://TU-APP.vercel.app` |
| **Redirect URLs** (una por línea, botón *Add URL*) | `http://localhost:3000/**` |
| | `https://TU-APP.vercel.app/**` |
| *(opcional, para los deploys de preview de Vercel)* | `https://*-TU-USUARIO-VERCEL.vercel.app/**` |
| *(si tenés dominio propio)* | `https://tudominio.com/**` |

Notas:

- La app pide volver a `origen + /` (por ejemplo `http://localhost:3000/`), así que el `/**` lo cubre.
- **`localhost` y `127.0.0.1` son distintos.** Abrí siempre `http://localhost:3000`. Si abrís `127.0.0.1`, Supabase no lo reconoce y te manda a la Site URL (producción).
- Si el puerto 3000 está ocupado, `serve` elige otro y el login falla. Por eso conviene `-l 3000`.
- **Síntoma de que falta una Redirect URL:** probás en local y después de elegir la cuenta de Google terminás en el sitio de Vercel, con un error de login.

## e) Cargar el código del grupo

Supabase → **SQL Editor** → New query:

```sql
insert into public.config_grupo (id, codigo_invitacion)
values (true, 'ACÁ-TU-CÓDIGO')
on conflict (id) do update set codigo_invitacion = excluded.codigo_invitacion;
```

- Mínimo 4 caracteres. No distingue mayúsculas ni espacios de los costados.
- Usá algo que no se adivine fácil (ej: `pinguino-fernet-27`, no `madryn`).
- Para cambiarlo, corré lo mismo con el código nuevo. Los que ya entraron no se ven afectados.
- Mientras no cargues un código, **nadie** puede entrar (la app dice "el grupo todavía no tiene código").
- Cada cuenta tiene 5 intentos fallidos cada 15 minutos.

## f) Publicar en Vercel

No hay variables de entorno: la URL y la anon key van en `js/config.js` (son públicas).

1. Completá `js/config.js` (paso a.4).
2. Redeployá como siempre: subí los archivos (git push, o `npx vercel --prod` desde la carpeta).
3. Verificá que el dominio final coincida con lo que pusiste en el paso d (Site URL y Redirect URLs) y en el paso b (JavaScript origins).

`.vercelignore` evita que `supabase/` y `SETUP.md` se publiquen (no tienen secretos, pero no hace falta que estén online).

---

## g) Hacerte admin

Solo el admin crea encuestas, preguntas y asados. El resto vota, responde y opina.

1. Entrá a la web con Google y el código del grupo, como cualquiera.
2. En Supabase > SQL Editor corré esto, con tu apodo tal cual lo elegiste:
   ```sql
   update public.perfiles set es_admin = true where lower(apodo) = lower('Gonza');
   ```
3. Recargá la web. En Encuestas, Preguntas y Asados te aparecen los botones "➕ Nuevo…", y en tu perfil dice "👑 admin".

Para sumar otro admin, repetí el paso 2 con su apodo. Para sacarlo, poné `false`.
Nadie se puede hacer admin desde la web: esa columna solo se cambia desde el SQL Editor.

> Si ya habías corrido `schema.sql` antes de esta versión, volvé a correrlo entero: es idempotente y agrega lo nuevo (columna `es_admin`, tabla de opiniones y las reglas de "solo el admin crea").

---

## h) Entrada con nombre + celu (reemplaza a Google)

Ahora se entra tocando tu nombre y poniendo tu número de celu, todo junto. Google, el código del grupo y el paso g ya no hacen falta: Gonza queda como admin desde `usuarios.sql`.

1. Supabase > SQL Editor: corré `supabase/schema.sql` (si no lo corriste) y después `supabase/usuarios.sql`. Al final tiene que mostrar los 19 con Gonza en `es_admin = true`.
2. Supabase > Authentication > Sign In / Providers:
   - **Email**: tiene que estar activado (es el que se usa por detrás).
   - **Allow new users to sign up**: desactivalo. Así nadie puede crearse una cuenta: solo existen las 19.
   - Google lo podés desactivar o dejar, ya no se usa.
3. Para sumar a alguien o cambiarle el número: editá la lista en `usuarios.sql`, agregá el nombre en `PIBES` de `js/app.js` y volvé a correr el SQL.

---

## i) Fotos y videos al Drive de Gonza

Cualquiera que entre ve la etiqueta **📸 Fotos** y sube lo que quiera. Va todo a una carpeta de tu Drive, "YA ESTAMOS · Fotos verano 26/27", que se crea sola la primera vez. Ocupa espacio de **tu** cuenta (la gratis trae 15 GB entre Drive, Gmail y Google Fotos). El permiso es `drive.file`: la app solo ve lo que sube ella, no el resto de tu Drive.

**1. Google Cloud** (<https://console.cloud.google.com>, podés usar el proyecto del paso b)
   - **APIs & Services → Library** → buscá **Google Drive API** → **Enable**.
   - **Google Auth Platform → Audience**: tiene que estar **In production**. En *Testing* el permiso se vence a los 7 días y las fotos dejan de subir.
   - **Clients → Create client** → *Web application*, nombre "Fotos". En **Authorized redirect URIs** poné `https://developers.google.com/oauthplayground`.
   - Copiá el **Client ID** y el **Client Secret** (el secret se muestra una sola vez).

**2. Autorizar tu Drive** (<https://developers.google.com/oauthplayground>)
   - Engranaje ⚙️ → tildá **Use your own OAuth credentials** → pegá el Client ID y el Secret.
   - A la izquierda, en *Input your own scopes*: `https://www.googleapis.com/auth/drive.file` → **Authorize APIs** → entrá con la cuenta donde querés las fotos.
   - **Exchange authorization code for tokens** → copiá el **Refresh token** (empieza con `1//`).

**3. Supabase → Edge Functions**
   - **Secrets**: agregá `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_REFRESH_TOKEN`. ⚠️ Van solo acá: nunca en el repo ni en `js/config.js`.
   - **Deploy a new function → Via Editor**: nombre `fotos` (tal cual), borrá el ejemplo, pegá todo `supabase/functions/fotos/index.ts` → **Deploy**.
   - En los detalles de la función, **desactivá "Verify JWT"** (la sesión la valida la función).

**4. Probar**: publicá la web, entrá, subí una foto y tocá **📂 Ver las fotos de todos**.

La primera vez que alguien toca **📂 Ver las fotos de todos**, la carpeta queda abierta para cualquiera que tenga el link (solo ver). Para cambiarlo: `VER_CON_LINK` en la función, y sacá el acceso por link en Drive. Podés cambiarle el nombre o moverla: la app la sigue encontrando.

| Mensaje en la app | Qué revisar |
|---|---|
| "Las fotos todavía no están conectadas" | Falta publicar la función `fotos` o alguno de los 3 secretos. |
| "Se desconectó el Drive" | El permiso venció o lo revocaste: repetí el punto 2 y actualizá `GOOGLE_REFRESH_TOKEN`. |
| "Se llenó el Drive de Gonza" | Liberá espacio o ampliá el plan de Google. |
| Se corta siempre con "Se cortó la conexión" | Mirá los **Logs** de la función. Suele ser la Drive API sin habilitar o "Verify JWT" activado. |

---

## Probar en local



```bash
cd VeranoAnashe
npx serve -l 3000 .
```

Abrí `http://localhost:3000` en el navegador. No abras el `index.html` con doble clic: con `file://` el login de Google no funciona.

## Problemas comunes

| Síntoma | Causa probable |
|---|---|
| `Error 400: redirect_uri_mismatch` (pantalla de Google) | En Google Cloud falta `https://TU-PROYECTO.supabase.co/auth/v1/callback` en *Authorized redirect URIs*. |
| `Error 403: access_denied` / "app no verificada" y no deja seguir | La pantalla de consentimiento quedó en *Testing*: publicala (b.2). |
| `Error 403: disallowed_useragent` | Se abrió dentro del navegador de Instagram/Facebook. Abrir el link en Chrome o Safari. |
| Volvés del login y seguís sin sesión, con el toast "No se pudo completar el login" | Abriste el link en un navegador y volviste en otro (por ejemplo, empezaste en el navegador de WhatsApp y terminó en Chrome). Entrá directamente desde Chrome o Safari. |
| En local te manda a producción después del login | Falta `http://localhost:3000/**` en Redirect URLs, o abriste `127.0.0.1`. |
| "Falta configurar Supabase en js/config.js" | Quedaron los valores `TU-PROYECTO` / `TU-ANON-KEY`. |
| "El grupo todavía no tiene código configurado" | Falta el paso e. |
