// =====================================================================
//  Edge Function "fotos": deja que los pibes suban fotos y videos al Drive de Gonza.
//
//  Los archivos NO pasan por acá. Esta función chequea que el que pide sea del
//  grupo, abre una "subida reanudable" en Drive y devuelve esa URL de un solo uso.
//  El celu manda el archivo directo a Google con esa URL.
//  Solo si eso falla (red o navegador que lo bloquea) los manda de a pedacitos por acá.
//
//  Se configura con 3 secretos (ver SETUP.md, paso i):
//    GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
//  "Verify JWT" va DESACTIVADO: la sesión se valida acá adentro.
// =====================================================================
const CARPETA = "YA ESTAMOS · Fotos verano 26/27";
const MARCA = "ya-estamos-fotos"; // identifica la carpeta aunque le cambies el nombre
const MAX_BYTES = 10 * 1024 ** 3;
const MAX_PEDAZO = 8 * 1024 ** 2;
// true = cualquiera que tenga el link ve la carpeta, sin pedir permiso por mail (no puede borrar ni editar).
// Si lo pasás a false, sacá también el acceso por link desde Drive.
const VER_CON_LINK = true;
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SUBIDA = "https://www.googleapis.com/upload/drive/v3/files";

class Falla extends Error {
  constructor(public codigo: string, public status = 400) { super(codigo); }
}

/* ---------------- Google ---------------- */
let token = { valor: "", vence: 0 };

async function tokenGoogle(): Promise<string> {
  if (token.valor && Date.now() < token.vence) return token.valor;
  const id = Deno.env.get("GOOGLE_CLIENT_ID");
  const secreto = Deno.env.get("GOOGLE_CLIENT_SECRET");
  const refresh = Deno.env.get("GOOGLE_REFRESH_TOKEN");
  if (!id || !secreto || !refresh) throw new Falla("sin_configurar", 503);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: id, client_secret: secreto, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const d = await r.json();
  if (!r.ok) {
    console.error("token de Google:", r.status, d.error, d.error_description);
    throw new Falla("drive_desconectado", 503);
  }
  token = { valor: d.access_token, vence: Date.now() + (d.expires_in - 120) * 1000 };
  return token.valor;
}

async function fallaDrive(r: Response, donde: string): Promise<Falla> {
  const txt = await r.text();
  console.error(donde, r.status, txt);
  if (r.status === 401) token = { valor: "", vence: 0 };
  return new Falla(/storageQuotaExceeded/.test(txt) ? "drive_lleno" : "drive_error", 502);
}

async function buscarCarpeta(auth: string) {
  const q = `mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='app' and value='${MARCA}' }`;
  // La más vieja primero: si dos la crean a la vez, todos terminan usando la misma
  const r = await fetch(`${DRIVE}?${new URLSearchParams({ q, orderBy: "createdTime", pageSize: "1", fields: "files(id,webViewLink)" })}`,
    { headers: { Authorization: auth } });
  if (!r.ok) throw await fallaDrive(r, "buscar carpeta");
  return (await r.json()).files[0] as { id: string; webViewLink: string } | undefined;
}

// Recién creada, Drive puede tardar unos segundos en mostrarla en las búsquedas
// (y de paso no se la busca de nuevo por cada foto)
let reciente: { datos: { id: string; webViewLink: string }; hasta: number } | null = null;
const recordar = (datos: { id: string; webViewLink: string }) => {
  reciente = { datos, hasta: Date.now() + 120_000 };
  return datos;
};

async function carpeta(auth: string) {
  if (reciente && Date.now() < reciente.hasta) return reciente.datos;
  const hay = await buscarCarpeta(auth);
  if (hay) return recordar(hay);
  const r = await fetch(`${DRIVE}?fields=id,webViewLink`, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({ name: CARPETA, mimeType: "application/vnd.google-apps.folder", appProperties: { app: MARCA } }),
  });
  if (!r.ok) throw await fallaDrive(r, "crear carpeta");
  const nueva = await r.json();
  return recordar((await buscarCarpeta(auth)) ?? nueva);
}

async function abrirConLink(auth: string, id: string) {
  const url = `${DRIVE}/${id}/permissions`;
  const r = await fetch(`${url}?fields=permissions(type)`, { headers: { Authorization: auth } });
  if (!r.ok) throw await fallaDrive(r, "ver permisos");
  if ((await r.json()).permissions.some((p: { type: string }) => p.type === "anyone")) return;
  const c = await fetch(url, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "anyone", role: "reader" }),
  });
  if (!c.ok) throw await fallaDrive(c, "abrir carpeta con link");
  await c.body?.cancel();
}

/* ---------------- quién pide ---------------- */
const conocidos = new Map<string, { perfil: { apodo: string }; hasta: number }>();

async function miembro(req: Request): Promise<{ apodo: string }> {
  // Se recuerda 2 minutos, para no volver a preguntar por cada foto de la tanda
  const sesion = req.headers.get("Authorization") ?? "";
  const c = conocidos.get(sesion);
  if (c && Date.now() < c.hasta) return c.perfil;
  const perfil = await buscarMiembro(req);
  if (conocidos.size > 100) conocidos.clear();
  conocidos.set(sesion, { perfil, hasta: Date.now() + 120_000 });
  return perfil;
}

async function buscarMiembro(req: Request): Promise<{ apodo: string }> {
  const base = Deno.env.get("SUPABASE_URL")!;
  const headers = {
    Authorization: req.headers.get("Authorization") ?? "",
    apikey: req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "",
  };
  const u = await fetch(`${base}/auth/v1/user`, { headers });
  if (!u.ok) throw new Falla("sin_sesion", 401);
  const { id } = await u.json();
  if (!id) throw new Falla("sin_sesion", 401);
  const p = await fetch(`${base}/rest/v1/perfiles?select=apodo&id=eq.${encodeURIComponent(id)}`, { headers });
  const [perfil] = p.ok ? await p.json() : [];
  if (!perfil) throw new Falla("no_es_del_grupo", 403);
  return perfil;
}

/* ---------------- acciones ---------------- */
// "2026-12-30_23-15_Gonza_IMG_1234.jpg": ordenado por fecha y se sabe de quién es
function nombreFinal(nombre: string, apodo: string, fecha: unknown) {
  const f = new Date(typeof fecha === "number" && fecha > 0 && fecha <= 8.64e15 ? fecha : Date.now());
  const cuando = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short",
  }).format(f).replace(" ", "_").replace(":", "-");
  const limpio = nombre.replace(/[\u0000-\u001f\/\\]/g, "-").slice(-120);
  return `${cuando}_${apodo}_${limpio}`;
}

// deno-lint-ignore no-explicit-any
async function iniciar(b: any, quien: { apodo: string }, origen: string) {
  const { nombre, tipo, bytes, fecha } = b;
  if (typeof nombre !== "string" || !nombre) throw new Falla("pedido_invalido");
  if (typeof tipo !== "string" || !/^(image|video)\/[\w.+-]+$/.test(tipo)) throw new Falla("tipo_invalido");
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Falla("pedido_invalido");
  if (bytes > MAX_BYTES) throw new Falla("muy_grande");

  const auth = `Bearer ${await tokenGoogle()}`;
  const { id } = await carpeta(auth);
  const r = await fetch(`${SUBIDA}?uploadType=resumable&fields=id`, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": tipo,
      "X-Upload-Content-Length": String(bytes),
      Origin: origen, // sin esto Google no deja que el navegador use la URL (CORS)
    },
    body: JSON.stringify({
      name: nombreFinal(nombre, quien.apodo, fecha),
      parents: [id],
      description: `Subida por ${quien.apodo} desde YA ESTAMOS`,
    }),
  });
  if (!r.ok) throw await fallaDrive(r, "iniciar subida");
  const url = r.headers.get("Location");
  if (!url) throw new Falla("drive_error", 502);
  return { url };
}

// ¿Cuánto llegó a recibir Google? (para retomar una subida cortada)
// deno-lint-ignore no-explicit-any
async function estado(b: any) {
  if (!Number.isSafeInteger(b.bytes)) throw new Falla("pedido_invalido");
  return await ponerEnDrive(b.url, `bytes */${b.bytes}`);
}

// Plan B: un pedacito del archivo que pasa por acá en vez de ir directo a Google
async function pedazo(req: Request) {
  const rango = req.headers.get("x-rango") ?? "";
  if (!/^bytes \d+-\d+\/\d+$/.test(rango)) throw new Falla("pedido_invalido");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_PEDAZO) throw new Falla("pedido_invalido", 413);
  const datos = await req.arrayBuffer();
  if (!datos.byteLength || datos.byteLength > MAX_PEDAZO) throw new Falla("pedido_invalido", 413);
  return await ponerEnDrive(req.headers.get("x-subida"), rango, datos);
}

async function ponerEnDrive(url: unknown, rango: string, body?: ArrayBuffer) {
  if (typeof url !== "string" || !url.startsWith(`${SUBIDA}?`)) throw new Falla("pedido_invalido");
  const r = await fetch(url, { method: "PUT", headers: { "Content-Range": rango }, body, redirect: "manual" });
  await r.body?.cancel();
  if (r.ok) return { listo: true };
  if (r.status === 308) {
    const m = /-(\d+)$/.exec(r.headers.get("Range") ?? "");
    return { desde: m ? Number(m[1]) + 1 : 0 };
  }
  if (r.status >= 500 || r.status === 429) throw new Falla("drive_error", 502);
  return { vencida: true };
}

/* ---------------- entrada ---------------- */
Deno.serve(async (req: Request) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": req.headers.get("Access-Control-Request-Headers") ?? "authorization, x-client-info, apikey, content-type",
  };
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method !== "POST") throw new Falla("pedido_invalido", 405);
    const quien = await miembro(req);
    if (req.headers.has("x-subida")) return Response.json(await pedazo(req), { headers: cors });
    const b = await req.json().catch(() => null);
    let res: unknown;
    if (b?.accion === "iniciar") res = await iniciar(b, quien, req.headers.get("Origin") ?? "");
    else if (b?.accion === "estado") res = await estado(b);
    else if (b?.accion === "carpeta") {
      const auth = `Bearer ${await tokenGoogle()}`;
      const c = await carpeta(auth);
      // Si no se puede abrir, igual se devuelve el link: el dueño entra lo mismo
      if (VER_CON_LINK) await abrirConLink(auth, c.id).catch((e) => console.error(e));
      res = { url: c.webViewLink };
    } else throw new Falla("pedido_invalido");
    return Response.json(res, { headers: cors });
  } catch (e) {
    if (!(e instanceof Falla)) console.error(e);
    const f = e instanceof Falla ? e : new Falla("error", 500);
    return Response.json({ error: f.codigo }, { status: f.status, headers: cors });
  }
});
