// =====================================================================
//  📸 Fotos: sube fotos y videos directo al Drive de Gonza, en calidad original.
//  La función supabase/functions/fotos da una URL de subida por archivo y el
//  celu manda el archivo a Google. Si se corta la señal, retoma desde donde quedó.
// =====================================================================
import { sb } from "./supabase.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { $, toast, burst } from "./ui.js";

const A_LA_VEZ = 3;
const INTENTOS = 6; // seguidos sin avanzar nada; si avanza, la cuenta vuelve a cero
const PEDAZO = 4 * 1024 * 1024; // Drive pide múltiplos de 256 KB
const SIN_AVANCE = 60e3; // si en 1 minuto no avanza nada, se corta y se retoma

// Android a veces no informa el tipo del archivo: se saca de la extensión
const TIPOS = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic",
  heif: "image/heif", dng: "image/x-adobe-dng", mp4: "video/mp4", mov: "video/quicktime", m4v: "video/x-m4v", "3gp": "video/3gpp", webm: "video/webm", mkv: "video/x-matroska" };
const tipoDe = f => f.type || TIPOS[f.name.split(".").pop().toLowerCase()] || "";

// Errores que no se arreglan reintentando
const FATALES = {
  sin_configurar: "Las fotos todavía no están conectadas. Avisale a Gonza.",
  drive_desconectado: "Se desconectó el Drive. Avisale a Gonza.",
  drive_lleno: "Se llenó el Drive de Gonza. Avisale.",
  muy_grande: "Pesa más de 10 GB.",
  tipo_invalido: "No es una foto ni un video.",
  pedido_invalido: "No se pudo leer el archivo.",
  sin_sesion: "Se venció tu sesión. Salí y volvé a entrar.",
  no_es_del_grupo: "Tu usuario no está habilitado.",
};

// item: { file, estado: espera|subiendo|listo|error, enviado, url, error }
const F = { activo: false, items: [], corriendo: 0, xhrs: new Set(), bound: false, wake: null, tanda: 0, puente: false };

/* ---------------- arranque / parada (los llama app.js) ---------------- */
export function startFotos() {
  if (!F.bound) { bind(); F.bound = true; }
  F.activo = true;
  $("#tagFotos").hidden = false;
  render();
}

export function stopFotos() {
  F.activo = false;
  F.tanda++; // lo que esté en vuelo queda descartado
  F.xhrs.forEach(x => x.abort());
  F.items = [];
  F.corriendo = 0;
  soltarPantalla();
  $("#tagFotos").hidden = true;
  if ($("#fotosSheet").open) $("#fotosSheet").close();
}

/* ---------------- subida ---------------- */
const espera = ms => new Promise(r => setTimeout(r, ms));
const fatal = codigo => Object.assign(new Error(codigo), { fatal: FATALES[codigo] });

async function pedir(body) {
  const { data, error } = await sb.functions.invoke("fotos", { body });
  if (!error) return data;
  const res = error.context;
  if (res instanceof Response) {
    const codigo = res.status === 404 ? "sin_configurar" : (await res.json().catch(() => ({}))).error;
    if (FATALES[codigo]) throw fatal(codigo);
    throw new Error(codigo || "servidor " + res.status);
  }
  throw new Error("sin conexión con el servidor");
}

// El primero va solo: si dos arrancan juntos la primera vez, cada uno crearía su carpeta en Drive
let primero = null;
async function iniciar(file) {
  const pedirUrl = () => pedir({ accion: "iniciar", nombre: file.name, tipo: tipoDe(file), bytes: file.size, fecha: file.lastModified });
  while (primero) { try { await primero; break; } catch {} }
  if (primero) return pedirUrl();
  const p = primero = pedirUrl();
  p.catch(() => { if (primero === p) primero = null; });
  return p;
}

// Un envío con progreso. Se corta solo si pasa un minuto sin avanzar.
function enviar(metodo, url, headers, cuerpo, alAvanzar) {
  return new Promise((ok, mal) => {
    const x = new XMLHttpRequest();
    let reloj;
    const latido = () => { clearTimeout(reloj); reloj = setTimeout(() => x.abort(), SIN_AVANCE); };
    x.open(metodo, url);
    for (const h in headers) x.setRequestHeader(h, headers[h]);
    x.upload.onprogress = e => { latido(); alAvanzar(e.loaded); };
    x.onload = () => ok(x);
    x.onerror = () => mal(new Error("envío cortado"));
    x.onabort = () => mal(new Error("envío trabado"));
    x.onloadend = () => { clearTimeout(reloj); F.xhrs.delete(x); };
    F.xhrs.add(x);
    latido();
    x.send(cuerpo);
  });
}

// Manda el archivo desde el byte `desde`, directo a Google. Termina cuando Google lo tiene entero.
async function mandarDirecto(item, desde) {
  const { file } = item;
  const headers = { "Content-Type": tipoDe(file) };
  if (desde) headers["Content-Range"] = `bytes ${desde}-${file.size - 1}/${file.size}`;
  let salio = false;
  try {
    const x = await enviar("PUT", item.url, headers, desde ? file.slice(desde) : file, n => { salio ||= n > 0; avance(item, desde + n); });
    if (x.status !== 200 && x.status !== 201) throw new Error("Drive " + x.status);
  } catch (e) {
    // Ni arrancó, o ya falló dos veces: de acá en más, por la función
    item.fallas = (item.fallas || 0) + 1;
    if (!salio || item.fallas >= 2) F.puente = true;
    throw e;
  }
}

// Plan B: de a pedacitos a través de la función, sin depender de que el navegador le hable a Google
async function mandarPorPuente(item, desde, tanda) {
  const { file } = item;
  while (tanda === F.tanda) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw fatal("sin_sesion");
    const hasta = Math.min(file.size, desde + PEDAZO);
    const base = desde;
    const x = await enviar("POST", `${SUPABASE_URL}/functions/v1/fotos`, {
      Authorization: `Bearer ${session.access_token}`,
      apikey: SUPABASE_ANON_KEY,
      "Content-Type": "application/octet-stream",
      "x-subida": item.url,
      "x-rango": `bytes ${desde}-${hasta - 1}/${file.size}`,
    }, file.slice(desde, hasta), n => avance(item, base + n));
    let r = {};
    try { r = JSON.parse(x.responseText); } catch {}
    if (r.listo) return;
    if (x.status !== 200 || !(r.desde > desde)) throw FATALES[r.error] ? fatal(r.error) : new Error(r.error || "puente " + x.status);
    desde = r.desde;
  }
}

const avance = (item, n) => { item.enviado = Math.min(item.file.size, n); render(); };

async function subir(item, tanda) {
  const { file } = item;
  let llego = 0; // hasta dónde confirmó Google
  for (let n = 0; ; n++) {
    try {
      let desde = 0;
      if (item.url) {
        const e = await pedir({ accion: "estado", url: item.url, bytes: file.size });
        if (e.listo) return;
        if (e.vencida) item.url = null; else desde = e.desde;
        if (desde > llego) { llego = desde; n = 0; }
      }
      if (!item.url) item.url = (await iniciar(file)).url;
      if (tanda !== F.tanda) return;
      item.enviado = desde;
      await (F.puente ? mandarPorPuente(item, desde, tanda) : mandarDirecto(item, desde));
      return;
    } catch (e) {
      if (tanda !== F.tanda) return;
      console.error(file.name, e);
      if (e.fatal || n + 1 >= INTENTOS) throw e;
      await espera(Math.min(30e3, 1500 * 2 ** n));
      if (tanda !== F.tanda) return;
    }
  }
}

async function siguiente() {
  const tanda = F.tanda;
  const item = F.items.find(i => i.estado === "espera");
  if (!item || F.corriendo >= A_LA_VEZ) return;
  F.corriendo++;
  item.estado = "subiendo";
  render();
  siguiente();
  try {
    await subir(item, tanda);
    if (tanda !== F.tanda) return;
    item.estado = "listo";
    item.enviado = item.file.size;
  } catch (e) {
    if (tanda !== F.tanda) return;
    item.estado = "error";
    item.enviado = 0;
    item.error = e.fatal || `Se cortó la conexión (${e.message}).`;
  }
  F.corriendo--;
  render();
  if (pendientes()) siguiente(); else terminar();
}

const pendientes = () => F.items.some(i => i.estado === "espera" || i.estado === "subiendo");

function terminar() {
  soltarPantalla();
  const mal = F.items.filter(i => i.estado === "error").length;
  const bien = F.items.filter(i => i.estado === "listo").length;
  if (mal) { toast(mal === 1 ? "Una no se pudo subir. Tocá Fotos para reintentar." : `${mal} no se pudieron subir. Tocá Fotos para reintentar.`); return; }
  toast(bien === 1 ? "¡Subida! Ya está en el Drive 📸" : `¡Listo! Las ${bien} ya están en el Drive 📸`);
  burst(innerWidth / 2, innerHeight / 3, 100);
}

function agregar(files) {
  // Si la tanda anterior terminó bien, se arranca la cuenta de nuevo
  if (!pendientes()) F.items = F.items.filter(i => i.estado === "error");
  const clave = f => `${f.name}|${f.size}|${f.lastModified}`;
  const ya = new Set(F.items.filter(i => i.estado !== "error").map(i => clave(i.file)));
  let afuera = 0;
  for (const file of files) {
    if (!file.size || !/^(image|video)\//.test(tipoDe(file))) { afuera++; continue; }
    if (ya.has(clave(file))) continue;
    ya.add(clave(file));
    F.items = F.items.filter(i => !(i.estado === "error" && clave(i.file) === clave(file)));
    F.items.push({ file, estado: "espera", enviado: 0, url: null, error: "" });
  }
  if (afuera) toast(afuera === 1 ? "Un archivo no era foto ni video, lo salteé." : `${afuera} archivos no eran fotos ni videos, los salteé.`);
  render();
  arrancar();
}

function arrancar() {
  if (!pendientes()) return;
  tenerPantalla();
  siguiente();
}

/* ---------------- que no se apague la pantalla mientras sube ---------------- */
async function tenerPantalla() {
  if (F.wake || !navigator.wakeLock || document.hidden) return;
  try {
    const w = await navigator.wakeLock.request("screen");
    if (!pendientes() || F.wake) { w.release(); return; }
    F.wake = w;
    w.addEventListener("release", () => { if (F.wake === w) F.wake = null; });
  } catch {}
}
function soltarPantalla() { F.wake?.release(); F.wake = null; }

/* ---------------- pantalla ---------------- */
const peso = b => b >= 1e9 ? `${(b / 1e9).toFixed(1).replace(".", ",")} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;

function render() {
  if (!F.activo) return;
  const total = F.items.length;
  const listas = F.items.filter(i => i.estado === "listo").length;
  const malas = F.items.filter(i => i.estado === "error");
  const subiendo = pendientes();
  const bytes = F.items.reduce((s, i) => s + i.file.size, 0);
  const enviado = F.items.reduce((s, i) => s + i.enviado, 0);
  const pct = bytes ? Math.floor(enviado / bytes * 100) : 0;

  $("#tagFotosN").textContent = subiendo ? `${pct}%` : malas.length ? "⚠️" : "Subir";
  $("#fotosElegir").textContent = total ? "➕ Sumar más" : "📸 Elegir fotos y videos";
  $("#fotosProg").hidden = !total;
  $("#fotosBar").value = pct;
  $("#fotosTxt").textContent = subiendo ? `${listas} de ${total} · ${peso(enviado)} de ${peso(bytes)}`
    : listas ? `✅ ${listas} de ${total} en el Drive` : "No se subió ninguna";
  $("#fotosAviso").hidden = !subiendo;

  $("#fotosErr").hidden = !malas.length;
  if (malas.length) {
    const motivos = [...new Set(malas.map(i => i.error))].join(" ");
    $("#fotosErrTxt").textContent = `${malas.length === 1 ? "1 no se pudo subir." : `${malas.length} no se pudieron subir.`} ${motivos}`;
  }
}

async function abrirDrive(e) {
  const b = e.currentTarget;
  // La pestaña se abre antes del await: si no, Safari la bloquea como popup
  const w = window.open("", "_blank");
  b.disabled = true;
  try {
    const { url } = await pedir({ accion: "carpeta" });
    if (w) { w.opener = null; w.location = url; } else location.href = url;
  } catch (err) {
    console.error(err);
    w?.close();
    toast(err.fatal || "No pude abrir el Drive. Probá de nuevo.");
  }
  b.disabled = false;
}

function bind() {
  const input = $("#fotosInput");
  $("#tagFotos").addEventListener("click", () => { render(); $("#fotosSheet").showModal(); });
  $("#fotosSheet").addEventListener("click", e => {
    if (e.target === e.currentTarget || e.target.closest("[data-cerrar]")) e.currentTarget.close();
  });
  $("#fotosElegir").addEventListener("click", () => input.click());
  input.addEventListener("change", () => { const fs = [...input.files]; input.value = ""; if (fs.length) agregar(fs); });
  $("#fotosRetry").addEventListener("click", () => {
    F.items.forEach(i => { if (i.estado === "error") { i.estado = "espera"; i.error = ""; } });
    render();
    arrancar();
  });
  $("#fotosDrive").addEventListener("click", abrirDrive);
  addEventListener("beforeunload", e => { if (pendientes()) { e.preventDefault(); e.returnValue = ""; } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && pendientes()) tenerPantalla(); });
}
