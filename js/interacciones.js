// =====================================================================
//  Encuestas, preguntas y asados.
//  Solo el admin (perfiles.es_admin) crea. El resto vota, responde y opina.
//  Esconder los botones es solo comodidad: quien lo hace cumplir es la RLS de Supabase.
// =====================================================================
import { sb } from "./supabase.js";
import { $, esc, toast, burst } from "./ui.js";

const TZ = "America/Argentina/Buenos_Aires";
const TABLAS = ["perfiles", "encuestas", "votos", "comentarios_encuesta", "preguntas", "respuestas", "asados", "asistencia_asado"];
const ESTADOS = [
  { v: "voy", txt: "Voy", ic: "🙋" },
  { v: "capaz", txt: "Capaz", ic: "🤔" },
  { v: "no puedo", txt: "No puedo", ic: "🙅" },
];
// tabla de Supabase -> lista en memoria
const CLAVE = { encuestas: "encuestas", comentarios_encuesta: "comentarios", preguntas: "preguntas", respuestas: "respuestas", asados: "asados" };

const S = {
  me: null, admin: false, status: "idle", // idle | loading | ok | error
  perfiles: new Map(), encuestas: [], votos: [], comentarios: [],
  preguntas: [], respuestas: [], asados: [], asistencia: [],
};
const abiertos = new Set();   // encuestas con las opiniones desplegadas
let pasadosAbiertos = false;  // lista de asados pasados desplegada
let canal = null, reloadT = null, bound = false, ocupado = false;

/* ---------------- arranque / parada (los llama app.js) ---------------- */
export function startInteracciones(perfil) {
  const cambio = S.me !== perfil.id;
  S.me = perfil.id;
  S.admin = !!perfil.es_admin;
  if (!bound) { bind(); bound = true; }
  document.querySelectorAll(".admin-only").forEach(el => { el.hidden = !S.admin; });
  if (cambio || S.status === "idle") { S.status = "loading"; renderAll(); reload(); }
  if (!canal) suscribir();
}

export function stopInteracciones() {
  if (canal) { sb.removeChannel(canal); canal = null; }
  clearTimeout(reloadT);
  S.me = null; S.admin = false; S.status = "idle";
  abiertos.clear();
  document.querySelectorAll(".nuevo").forEach(cerrarForm);
}

/* ---------------- datos ---------------- */
async function reload() {
  clearTimeout(reloadT);
  const q = (t, cols, orden, asc) => {
    let r = sb.from(t).select(cols);
    if (orden) r = r.order(orden, { ascending: asc });
    return r;
  };
  const res = await Promise.all([
    q("perfiles", "id, apodo, emoji, avatar_url"),
    q("encuestas", "*", "created_at", false),
    q("votos", "encuesta_id, perfil_id, opcion"),
    q("comentarios_encuesta", "*", "created_at", true),
    q("preguntas", "*", "created_at", false),
    q("respuestas", "*", "created_at", true),
    q("asados", "*", "fecha", true),
    q("asistencia_asado", "asado_id, perfil_id, estado"),
  ]);
  if (!S.me) return; // salió mientras cargaba

  const fallo = res.find(r => r.error);
  if (fallo) {
    console.error(fallo.error);
    if (S.status === "ok") toast("No pude actualizar. Revisá la conexión.");
    else { S.status = "error"; renderAll(); }
    return;
  }
  const [p, e, v, c, pr, r, a, as] = res.map(x => x.data || []);
  S.perfiles = new Map(p.map(x => [x.id, x]));
  Object.assign(S, { encuestas: e, votos: v, comentarios: c, preguntas: pr, respuestas: r, asados: a, asistencia: as, status: "ok" });
  renderAll();
}

const programarReload = () => { clearTimeout(reloadT); reloadT = setTimeout(reload, 300); };

// Realtime: ante cualquier cambio se vuelve a traer todo (somos pocos, sobra)
function suscribir() {
  canal = sb.channel("ya-estamos-interacciones");
  for (const table of TABLAS) canal.on("postgres_changes", { event: "*", schema: "public", table }, programarReload);
  canal.subscribe();
}

/* ---------------- helpers ---------------- */
const quien = id => S.perfiles.get(id) || { apodo: "Alguien" };
const inicial = s => (Array.from(String(s || "?").trim())[0] || "?").toUpperCase();

function avHTML(p) {
  if (p?.emoji) return `<span class="av av-emoji">${esc(p.emoji)}</span>`;
  if (p?.avatar_url) return `<span class="av"><img src="${esc(p.avatar_url)}" alt="" referrerpolicy="no-referrer" loading="lazy"></span>`;
  return `<span class="av">${esc(inicial(p?.apodo))}</span>`;
}
const persona = id => { const p = quien(id); return `<span class="pchip"><span class="mini">${avHTML(p)}</span>${esc(p.apodo)}</span>`; };

const fmt = (iso, opt) => new Intl.DateTimeFormat("es-AR", { timeZone: TZ, ...opt }).format(new Date(iso));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const cerrada = e => !!e.cierra_el && new Date(e.cierra_el) <= new Date();

function hace(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return "recién";
  const m = Math.floor(s / 60); if (m < 60) return `hace ${m} min`;
  const h = Math.floor(m / 60); if (h < 24) return `hace ${h} h`;
  const d = Math.floor(h / 24); if (d < 7) return `hace ${d} ${d === 1 ? "día" : "días"}`;
  return fmt(iso, { day: "numeric", month: "short" });
}

// Días de calendario (hora argentina) entre hoy y la fecha
const diaAR = d => { const [y, m, dd] = fmt(d, { year: "numeric", month: "2-digit", day: "2-digit" }).split("/").reverse().map(Number); return Date.UTC(y, m - 1, dd); };
function cuandoFalta(iso) {
  const n = Math.round((diaAR(iso) - diaAR(new Date())) / 864e5);
  if (n <= 0) return "hoy";
  if (n === 1) return "mañana";
  return `en ${n} días`;
}

// Vuelve a pintar una lista sin perder lo que alguien estaba escribiendo
function pintar(el, html) {
  const vals = {};
  el.querySelectorAll("[data-key]").forEach(i => { if (i.value) vals[i.dataset.key] = i.value; });
  const act = document.activeElement;
  const foco = el.contains(act) ? act.dataset?.key : null;
  const sel = foco ? [act.selectionStart, act.selectionEnd] : null;
  el.innerHTML = html;
  el.querySelectorAll("[data-key]").forEach(i => { if (vals[i.dataset.key] != null) i.value = vals[i.dataset.key]; });
  if (foco) {
    const i = el.querySelector(`[data-key="${CSS.escape(foco)}"]`);
    if (i) { i.focus({ preventScroll: true }); try { i.setSelectionRange(...sel); } catch {} }
  }
}

function estadoHTML() {
  if (S.status === "loading" || S.status === "idle") return `<div class="box empty"><span class="big spin">🌀</span>Cargando…</div>`;
  if (S.status === "error") return `<div class="box empty"><span class="big">📡</span>No pude traer los datos.<br><button type="button" class="btn" data-act="reintentar">Reintentar</button></div>`;
  return null;
}
const vacio = (ic, txt, txtAdmin) => `<div class="box empty"><span class="big">${ic}</span>${S.admin ? txtAdmin : txt}</div>`;

// Hilo de opiniones / respuestas (sirve para encuestas y preguntas)
function hiloHTML(items, tabla, fk, id, ph, vacioTxt) {
  const lis = items.map(c => {
    const p = quien(c.autor_id);
    const puede = c.autor_id === S.me || S.admin;
    return `<li class="com">
      <span class="mini">${avHTML(p)}</span>
      <div class="ct"><b>${esc(p.apodo)}</b> <small>${hace(c.created_at)}</small><p>${esc(c.texto)}</p></div>
      ${puede ? `<button type="button" class="x" data-act="borrar" data-tabla="${tabla}" data-id="${c.id}" aria-label="Borrar">✕</button>` : ""}
    </li>`;
  }).join("");
  return `<div class="hilo">
    ${lis ? `<ul class="coms">${lis}</ul>` : `<p class="hint">${vacioTxt}</p>`}
    <form class="com-form" data-form="${tabla}" data-fk="${fk}" data-id="${id}" novalidate>
      <input class="input" name="texto" data-key="${tabla}:${id}" maxlength="500" placeholder="${ph}" autocomplete="off" enterkeyhint="send" aria-label="${ph}">
      <button class="btn sun" type="submit" aria-label="Mandar">➤</button>
    </form>
  </div>`;
}

/* ---------------- ENCUESTAS ---------------- */
function encuestaHTML(e) {
  const votos = S.votos.filter(v => v.encuesta_id === e.id);
  const mio = votos.find(v => v.perfil_id === S.me)?.opcion;
  const total = votos.length;
  const cerr = cerrada(e);
  const cuenta = e.opciones.map((_, i) => votos.filter(v => v.opcion === i).length);
  const max = Math.max(0, ...cuenta);

  const opts = e.opciones.map((o, i) => {
    const vs = votos.filter(v => v.opcion === i);
    const n = vs.length, pct = total ? Math.round((n * 100) / total) : 0;
    const cls = ["opt", mio === i && "mine", cerr && n === max && n > 0 && "win"].filter(Boolean).join(" ");
    return `<div class="opt-wrap">
      <button type="button" class="${cls}" data-act="votar" data-id="${e.id}" data-i="${i}" aria-pressed="${mio === i}" ${cerr ? "disabled" : ""}>
        <span class="fill" style="width:${pct}%"></span>
        <span class="ol">${mio === i ? "✅ " : ""}${esc(o)}</span>
        <span class="oc">${n} · ${pct}%</span>
      </button>
      ${n ? `<div class="who">${vs.map(v => persona(v.perfil_id)).join("")}</div>` : ""}
    </div>`;
  }).join("");

  const coms = S.comentarios.filter(c => c.encuesta_id === e.id);
  const open = abiertos.has(e.id);
  const pie = cerr ? "Cerrada"
    : e.cierra_el ? `Cierra el ${fmt(e.cierra_el, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}`
    : mio == null ? "Tocá una opción para votar" : "Tocá otra para cambiar, o la misma para sacar el voto";

  return `<article class="box item${cerr ? " closed" : ""}">
    <div class="meta">${persona(e.autor_id)}<span>· ${hace(e.created_at)}</span>${cerr ? `<span class="badge">🔒 Cerrada</span>` : ""}</div>
    <h3 class="q">${esc(e.pregunta)}</h3>
    <div class="opts">${opts}</div>
    <p class="hint">${total} ${total === 1 ? "voto" : "votos"} · ${pie}</p>
    <div class="foot">
      <button type="button" class="chipbtn${open ? " on" : ""}" data-act="opiniones" data-id="${e.id}" aria-expanded="${open}">💬 Opiniones${coms.length ? ` (${coms.length})` : ""}</button>
      ${S.admin ? `<button type="button" class="chipbtn" data-act="cerrar" data-id="${e.id}">${cerr ? "🔓 Reabrir" : "🔒 Cerrar"}</button>
      <button type="button" class="chipbtn danger" data-act="borrar" data-tabla="encuestas" data-id="${e.id}" aria-label="Borrar encuesta">🗑️</button>` : ""}
    </div>
    ${open ? hiloHTML(coms, "comentarios_encuesta", "encuesta_id", e.id, "Tu opinión…", "Nadie opinó todavía. Arrancá vos.") : ""}
  </article>`;
}

function renderEncuestas() {
  const el = $("#listEncuestas");
  const st = estadoHTML(); if (st) return pintar(el, st);
  if (!S.encuestas.length) return pintar(el, vacio("📊",
    "Todavía no hay encuestas. Cuando el admin tire una, aparece acá.",
    "Todavía no hay encuestas. Creá la primera con el botón de arriba."));
  // las abiertas primero, después las cerradas; dentro de cada grupo, las más nuevas arriba
  const lista = [...S.encuestas].sort((a, b) => (cerrada(a) - cerrada(b)) || (new Date(b.created_at) - new Date(a.created_at)));
  pintar(el, lista.map(encuestaHTML).join(""));
}

async function votar(id, i) {
  if (ocupado) return;
  const e = S.encuestas.find(x => x.id === id);
  if (!e || cerrada(e)) return;
  const prev = S.votos.find(v => v.encuesta_id === id && v.perfil_id === S.me);
  ocupado = true;
  let pedido;
  if (prev && prev.opcion === i) {
    S.votos = S.votos.filter(v => v !== prev);
    pedido = sb.from("votos").delete().eq("encuesta_id", id).eq("perfil_id", S.me);
  } else {
    S.votos = S.votos.filter(v => v !== prev).concat({ encuesta_id: id, perfil_id: S.me, opcion: i });
    pedido = sb.from("votos").upsert({ encuesta_id: id, perfil_id: S.me, opcion: i }, { onConflict: "encuesta_id,perfil_id" });
  }
  renderEncuestas();
  const { error } = await pedido;
  ocupado = false;
  if (error) {
    console.error(error);
    toast(/cerr/i.test(error.message || "") ? "La encuesta ya cerró." : "No se pudo guardar el voto.");
    reload();
  } else if (!prev) toast("Voto guardado 🗳️");
}

async function cerrarEncuesta(id) {
  const e = S.encuestas.find(x => x.id === id); if (!e) return;
  const reabrir = cerrada(e);
  const { error } = await sb.from("encuestas").update({ cierra_el: reabrir ? null : new Date().toISOString() }).eq("id", id);
  if (error) { console.error(error); toast("No se pudo."); return; }
  toast(reabrir ? "Encuesta reabierta 🔓" : "Encuesta cerrada 🔒");
  reload();
}

/* ---------------- PREGUNTAS ---------------- */
function preguntaHTML(p) {
  const rs = S.respuestas.filter(r => r.pregunta_id === p.id);
  return `<article class="box item">
    <div class="meta">${persona(p.autor_id)}<span>· ${hace(p.created_at)}</span>
      ${S.admin ? `<button type="button" class="x" data-act="borrar" data-tabla="preguntas" data-id="${p.id}" aria-label="Borrar pregunta">🗑️</button>` : ""}</div>
    <h3 class="q">${esc(p.texto)}</h3>
    <p class="hint">${rs.length} ${rs.length === 1 ? "respuesta" : "respuestas"}</p>
    ${hiloHTML(rs, "respuestas", "pregunta_id", p.id, "Tu respuesta…", "Nadie respondió todavía.")}
  </article>`;
}

function renderPreguntas() {
  const el = $("#listPreguntas");
  const st = estadoHTML(); if (st) return pintar(el, st);
  if (!S.preguntas.length) return pintar(el, vacio("💬",
    "Todavía no hay preguntas. Cuando el admin tire una, aparece acá.",
    "Todavía no hay preguntas. Tirá la primera con el botón de arriba."));
  pintar(el, S.preguntas.map(preguntaHTML).join(""));
}

/* ---------------- ASADOS ---------------- */
function asadoHTML(a, destacado, pasado) {
  const as = S.asistencia.filter(x => x.asado_id === a.id);
  const mio = as.find(x => x.perfil_id === S.me)?.estado;
  const dia = cap(fmt(a.fecha, { weekday: "long", day: "numeric", month: "long" }));
  const hora = fmt(a.fecha, { hour: "2-digit", minute: "2-digit", hour12: false });

  const botones = ESTADOS.map(s => {
    const n = as.filter(x => x.estado === s.v).length;
    return `<button type="button" class="est${mio === s.v ? " mine" : ""}" data-act="asistir" data-id="${a.id}" data-v="${s.v}" aria-pressed="${mio === s.v}" ${pasado ? "disabled" : ""}>
      <span class="ic">${s.ic}</span><span>${s.txt}</span><b>${n}</b></button>`;
  }).join("");
  const listas = ESTADOS.map(s => {
    const ps = as.filter(x => x.estado === s.v);
    return ps.length ? `<div class="lista"><span class="lt">${s.ic} ${s.txt}</span><div class="who">${ps.map(x => persona(x.perfil_id)).join("")}</div></div>` : "";
  }).join("");

  return `<article class="box item asado${destacado ? " destacado" : ""}${pasado ? " closed" : ""}">
    ${destacado ? `<span class="kick">🔥 PRÓXIMO ASADO · ${cuandoFalta(a.fecha).toUpperCase()}</span>` : ""}
    <h3 class="q">${esc(dia)} · <span class="nw">${hora}&nbsp;h</span></h3>
    <p class="lugar">📍 ${esc(a.lugar)}</p>
    ${a.nota ? `<p class="nota">${esc(a.nota)}</p>` : ""}
    <div class="estados">${botones}</div>
    ${listas}
    <div class="meta bottom">organiza ${persona(a.organizador_id)}
      ${S.admin ? `<button type="button" class="x" data-act="borrar" data-tabla="asados" data-id="${a.id}" aria-label="Borrar asado">🗑️</button>` : ""}</div>
  </article>`;
}

function renderAsados() {
  const el = $("#listAsados");
  const st = estadoHTML(); if (st) return pintar(el, st);
  const corte = Date.now() - 12 * 36e5; // un asado sigue "vigente" hasta 12 h después de empezar
  const prox = S.asados.filter(a => new Date(a.fecha) >= corte);
  const pas = S.asados.filter(a => new Date(a.fecha) < corte).reverse();
  let html = prox.length
    ? prox.map((a, i) => asadoHTML(a, i === 0, false)).join("")
    : vacio("🥩", "No hay asados armados. Cuando el admin proponga uno, aparece acá.", "No hay asados armados. Proponé uno con el botón de arriba.");
  if (pas.length) {
    html += `<details class="plegable pasados"${pasadosAbiertos ? " open" : ""}>
      <summary class="btn"><span class="ver">🕰️ Asados pasados (${pas.length})</span><span class="ocultar">🙈 Ocultar pasados</span></summary>
      <div class="plegable-body feed">${pas.map(a => asadoHTML(a, false, true)).join("")}</div>
    </details>`;
  }
  pintar(el, html);
}

async function asistir(id, v) {
  if (ocupado) return;
  const prev = S.asistencia.find(x => x.asado_id === id && x.perfil_id === S.me);
  ocupado = true;
  let pedido;
  if (prev && prev.estado === v) {
    S.asistencia = S.asistencia.filter(x => x !== prev);
    pedido = sb.from("asistencia_asado").delete().eq("asado_id", id).eq("perfil_id", S.me);
  } else {
    S.asistencia = S.asistencia.filter(x => x !== prev).concat({ asado_id: id, perfil_id: S.me, estado: v });
    pedido = sb.from("asistencia_asado").upsert({ asado_id: id, perfil_id: S.me, estado: v }, { onConflict: "asado_id,perfil_id" });
  }
  renderAsados();
  const { error } = await pedido;
  ocupado = false;
  if (error) { console.error(error); toast("No se pudo guardar."); reload(); return; }
  if (v === "voy" && prev?.estado !== "voy") { toast("Anotado. Traé algo 🥩"); burst(innerWidth / 2, innerHeight / 2, 80); }
}

/* ---------------- borrar ---------------- */
const CONFIRMAR = {
  encuestas: "¿Borrar la encuesta? Se van también los votos y las opiniones.",
  preguntas: "¿Borrar la pregunta y todas sus respuestas?",
  asados: "¿Borrar el asado? Se pierde la lista de quién va.",
  comentarios_encuesta: "¿Borrar esta opinión?",
  respuestas: "¿Borrar esta respuesta?",
};
async function borrar(tabla, id) {
  if (!CLAVE[tabla] || !confirm(CONFIRMAR[tabla])) return;
  S[CLAVE[tabla]] = S[CLAVE[tabla]].filter(x => x.id !== id);
  renderAll();
  const { error } = await sb.from(tabla).delete().eq("id", id);
  if (error) { console.error(error); toast("No se pudo borrar."); }
  reload();
}

/* ---------------- opinar / responder ---------------- */
async function comentar(form) {
  const input = form.elements.texto;
  const texto = input.value.trim().replace(/\s+/g, " ");
  if (!texto) { input.focus(); return; }
  const btn = form.querySelector("button");
  btn.disabled = true;
  const { error } = await sb.from(form.dataset.form).insert({ [form.dataset.fk]: form.dataset.id, texto });
  btn.disabled = false;
  if (error) { console.error(error); toast("No se pudo mandar. Probá de nuevo."); return; }
  input.value = "";
  reload();
}

/* ---------------- formularios del admin ---------------- */
function abrirForm(id) {
  const f = $("#" + id);
  if (!f) return;
  f.reset();
  errorForm(f, "");
  if (id === "fEncuesta") {
    f.querySelector(".opc-list").innerHTML = "";
    agregarOpcion(f); agregarOpcion(f);
    f.querySelector(".opciones").hidden = true;
  }
  f.hidden = false;
  f.previousElementSibling.hidden = true; // el botón "➕ Nueva…"
  f.querySelector("textarea, input:not([type=radio])")?.focus({ preventScroll: true });
  mostrarFinal(f);
}

// Lleva el final de un bloque a la vista, por encima del dock (el margen lo da scroll-margin-bottom en app.css).
// Se espera un frame para que el teclado del celu y el render ya hayan acomodado la página.
function mostrarFinal(el) {
  if (!el) return;
  requestAnimationFrame(() => el.scrollIntoView({ block: "nearest", behavior: "smooth" }));
}

function cerrarForm(f) {
  if (!f) return;
  f.hidden = true;
  if (f.previousElementSibling) f.previousElementSibling.hidden = false;
}

function errorForm(f, msg) {
  const el = f.querySelector(".err");
  el.textContent = msg;
  el.hidden = !msg;
}

function agregarOpcion(f) {
  const list = f.querySelector(".opc-list");
  const n = list.children.length;
  if (n >= 6) { toast("Máximo 6 opciones."); return; }
  const row = document.createElement("div");
  row.className = "opc-row";
  row.innerHTML = `<input class="input" maxlength="80" placeholder="Opción ${n + 1}" aria-label="Opción ${n + 1}">
    <button type="button" class="x" data-act="quitar-opc" aria-label="Quitar opción">✕</button>`;
  list.append(row);
  if (n >= 2) row.querySelector("input").focus();
}

function quitarOpcion(btn) {
  const list = btn.closest(".opc-list");
  if (list.children.length <= 2) { toast("Tiene que haber al menos 2 opciones."); return; }
  btn.closest(".opc-row").remove();
  [...list.querySelectorAll("input")].forEach((i, k) => { i.placeholder = `Opción ${k + 1}`; i.setAttribute("aria-label", `Opción ${k + 1}`); });
}

const errorRLS = error => /row-level security|permission denied/i.test(error?.message || "");

async function enviarCreacion(f, tabla, fila, okMsg) {
  const btn = f.querySelector("button[type=submit]");
  btn.disabled = true;
  const { error } = await sb.from(tabla).insert(fila);
  btn.disabled = false;
  if (error) {
    console.error(error);
    errorForm(f, errorRLS(error) ? "Solo el admin puede crear esto." : "No se pudo guardar. Probá de nuevo.");
    return;
  }
  cerrarForm(f);
  toast(okMsg);
  burst(innerWidth / 2, innerHeight / 3, 100);
  reload();
}

function crearEncuesta(f) {
  const pregunta = f.elements.pregunta.value.trim().replace(/\s+/g, " ");
  const tipo = f.elements.tipo.value;
  const opciones = tipo === "sino"
    ? ["Sí", "No"]
    : [...f.querySelectorAll(".opc-list input")].map(i => i.value.trim()).filter(Boolean);
  if (!pregunta) return errorForm(f, "Falta la pregunta.");
  if (opciones.length < 2) return errorForm(f, "Poné al menos 2 opciones.");
  if (new Set(opciones.map(o => o.toLowerCase())).size !== opciones.length) return errorForm(f, "Hay opciones repetidas.");
  let cierra_el = null;
  if (f.elements.cierra.value) {
    const d = new Date(f.elements.cierra.value);
    if (isNaN(d) || d <= new Date()) return errorForm(f, "La fecha de cierre tiene que ser en el futuro.");
    cierra_el = d.toISOString();
  }
  enviarCreacion(f, "encuestas", { pregunta, opciones, cierra_el }, "Encuesta publicada 📊");
}

function crearPregunta(f) {
  const texto = f.elements.texto.value.trim().replace(/\s+/g, " ");
  if (!texto) return errorForm(f, "Falta la pregunta.");
  enviarCreacion(f, "preguntas", { texto }, "Pregunta publicada 💬");
}

function crearAsado(f) {
  const fecha = f.elements.fecha.value;
  const lugar = f.elements.lugar.value.trim();
  const nota = f.elements.nota.value.trim();
  if (!fecha) return errorForm(f, "Falta la fecha y la hora.");
  const d = new Date(fecha);
  if (isNaN(d)) return errorForm(f, "Esa fecha no me sirve.");
  if (!lugar) return errorForm(f, "Falta el lugar.");
  enviarCreacion(f, "asados", { fecha: d.toISOString(), lugar, nota: nota || null }, "Asado armado 🔥");
}

/* ---------------- render y eventos ---------------- */
function renderAll() {
  renderEncuestas();
  renderPreguntas();
  renderAsados();
}

function bind() {
  const zona = "#tab-encuestas, #tab-preguntas, #tab-asados";

  document.addEventListener("click", ev => {
    const b = ev.target.closest("[data-act]");
    if (!b || !S.me || !b.closest(zona)) return;
    const { act, id } = b.dataset;
    switch (act) {
      case "nuevo": abrirForm(b.dataset.form); break;
      case "cancelar": cerrarForm(b.closest("form")); break;
      case "add-opc": agregarOpcion(b.closest("form")); break;
      case "quitar-opc": quitarOpcion(b); break;
      case "reintentar": S.status = "loading"; renderAll(); reload(); break;
      case "votar": votar(id, Number(b.dataset.i)); break;
      case "cerrar": cerrarEncuesta(id); break;
      case "asistir": asistir(id, b.dataset.v); break;
      case "borrar": borrar(b.dataset.tabla, id); break;
      case "opiniones":
        if (abiertos.has(id)) abiertos.delete(id); else abiertos.add(id);
        renderEncuestas();
        if (abiertos.has(id)) {
          const input = $(`[data-key="comentarios_encuesta:${CSS.escape(id)}"]`);
          input?.focus({ preventScroll: true });
          mostrarFinal(input?.closest(".hilo"));
        }
        break;
    }
  });

  document.addEventListener("submit", ev => {
    const f = ev.target;
    if (!f.closest(zona) || !S.me) return;
    ev.preventDefault();
    if (f.dataset.form) comentar(f);
    else if (f.id === "fEncuesta") crearEncuesta(f);
    else if (f.id === "fPregunta") crearPregunta(f);
    else if (f.id === "fAsado") crearAsado(f);
  });

  // Sí/No vs. opciones a mano
  $("#fEncuesta").addEventListener("change", ev => {
    if (ev.target.name === "tipo") ev.currentTarget.querySelector(".opciones").hidden = ev.target.value !== "opciones";
  });

  // Recordar si la lista de asados pasados está abierta (toggle no burbujea: se escucha en captura)
  document.addEventListener("toggle", ev => {
    if (ev.target.classList?.contains("pasados")) pasadosAbiertos = ev.target.open;
  }, true);

  // Al volver a la app, refrescar (por si Realtime se cortó con el celu bloqueado)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && S.me && S.status !== "loading") programarReload();
  });

  // Que "hace 5 min" no quede viejo
  setInterval(() => { if (S.status === "ok" && document.visibilityState === "visible") renderAll(); }, 60_000);
}
