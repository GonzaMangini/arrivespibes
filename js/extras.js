// =====================================================================
//  Etiquetas flotantes de la derecha: 🎁 Amigo invisible y 🏖️ Días de playa.
//  Las tablas salen de supabase/amigo_invisible_playa.sql. Si todavía no se
//  corrió, las etiquetas se ven igual y avisan "todavía no se sorteó" / no cargan.
// =====================================================================
import { sb } from "./supabase.js";
import { $, esc, toast, burst, avatarEl } from "./ui.js";

const TZ = "America/Argentina/Buenos_Aires";
const DIA_AI = "2026-12-30";                 // el asado del amigo invisible
const DAY = 86400e3;

const X = { me: null, perfiles: new Map(), amigo: undefined, playa: [], canal: null, bound: false, revelado: false };

/* ---------------- fechas (siempre en hora de Argentina) ---------------- */
const hoyAR = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()); // YYYY-MM-DD
const diasEntre = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY);
const fechaCorta = iso => { const [, m, d] = iso.split("-"); return `${+d}/${+m}`; };
const diaSemana = iso => new Intl.DateTimeFormat("es-AR", { weekday: "short", timeZone: "UTC" })
  .format(new Date(iso + "T12:00:00Z")).replace(".", "");

function faltaAI() {
  const f = diasEntre(hoyAR(), DIA_AI);
  if (f > 1) return { corto: `${f}d`, largo: `Faltan <b>${f}</b> días` };
  if (f === 1) return { corto: "¡mañana!", largo: "¡Es <b>mañana</b>!" };
  if (f === 0) return { corto: "¡hoy!", largo: "¡Es <b>hoy</b>! 🎉" };
  return { corto: "ya fue", largo: "Ya fue. ¿Quién la rompió con el regalo?" };
}

/* ---------------- arranque / parada (los llama app.js) ---------------- */
export function startExtras(perfil) {
  if (!X.bound) { bind(); X.bound = true; }
  const cambio = X.me !== perfil.id;
  X.me = perfil.id;
  if (cambio) { X.amigo = undefined; X.revelado = false; X.playa = []; }
  $("#tags").hidden = false;
  renderTags();
  cargar();
  if (!X.canal) {
    X.canal = sb.channel("extras")
      .on("postgres_changes", { event: "*", schema: "public", table: "dias_playa" }, () => cargarPlaya())
      .subscribe();
  }
}

export function stopExtras() {
  if (X.canal) { sb.removeChannel(X.canal); X.canal = null; }
  X.me = null; X.amigo = undefined; X.playa = []; X.revelado = false;
  $("#tags").hidden = true;
  $("#aiSheet")?.open && $("#aiSheet").close();
  $("#playaSheet")?.open && $("#playaSheet").close();
}

/* ---------------- datos ---------------- */
async function cargar() {
  const [p, a] = await Promise.all([
    sb.from("perfiles").select("id, apodo, emoji, avatar_url"),
    sb.from("amigo_invisible").select("recibe_id").maybeSingle(),
  ]);
  if (!p.error) X.perfiles = new Map(p.data.map(x => [x.id, x]));
  X.amigo = a.error ? null : (a.data?.recibe_id ?? null);
  await cargarPlaya();
}

async function cargarPlaya() {
  if (!X.me) return;
  const { data, error } = await sb.from("dias_playa").select("perfil_id, dia");
  X.playa = error ? [] : data;
  renderTags();
  if ($("#playaSheet").open) renderPlaya();
}

/* ---------------- etiquetas ---------------- */
function renderTags() {
  $("#tagAIn").textContent = faltaAI().corto;
  const mios = X.playa.filter(d => d.perfil_id === X.me).length;
  $("#tagPlayaN").textContent = mios;
  $("#tagPlaya").setAttribute("aria-label", `Días de playa: llevás ${mios}`);
}

/* ---------------- 🎁 amigo invisible ---------------- */
function renderAI() {
  $("#aiFalta").innerHTML = faltaAI().largo;
  const box = $("#aiBox");
  if (X.amigo === undefined) { box.innerHTML = `<p class="x-muted">Cargando…</p>`; return; }
  const p = X.amigo && X.perfiles.get(X.amigo);
  if (!p) {
    box.innerHTML = `<p class="x-muted">Todavía no se hizo el sorteo. Cuando esté, acá te aparece a quién le regalás.</p>`;
    return;
  }
  if (!X.revelado) {
    box.innerHTML = `<button type="button" class="x-sobre" id="aiRevelar">
      <span class="x-sobre-ic">✉️</span><span>Tocá para ver a quién le regalás</span>
      <small>Fijate que nadie esté mirando 👀</small></button>`;
    return;
  }
  box.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "x-amigo";
  const av = document.createElement("div");
  av.className = "sav";
  av.append(avatarEl(p));
  wrap.innerHTML = `<span class="x-lbl">Te toca regalarle a</span>`;
  wrap.append(av);
  wrap.insertAdjacentHTML("beforeend", `<div class="sname">${esc(p.apodo)}</div>
    <p class="x-muted">Shhh 🤫 No se lo digas a nadie.</p>
    <button type="button" class="linkbtn" id="aiOcultar">Ocultar</button>`);
  box.append(wrap);
}

/* ---------------- 🏖️ días de playa ---------------- */
function renderPlaya() {
  const hoy = hoyAR();
  const mios = X.playa.filter(d => d.perfil_id === X.me).map(d => d.dia).sort().reverse();
  const fuiHoy = mios.includes(hoy);

  $("#playaYo").textContent = mios.length;
  const btn = $("#playaHoy");
  btn.textContent = fuiHoy ? "✅ Hoy fuiste · tocá para desmarcar" : "🏖️ Hoy fui a la playa";
  btn.classList.toggle("sun", !fuiHoy);
  btn.dataset.marcado = fuiHoy ? "1" : "";
  $("#playaOtro").max = hoy;

  $("#playaMios").innerHTML = mios.length
    ? mios.map(d => `<button type="button" class="x-chip" data-dia="${d}" aria-label="Quitar el ${fechaCorta(d)}">${diaSemana(d)} ${fechaCorta(d)} <span aria-hidden="true">✕</span></button>`).join("")
    : `<p class="x-muted">Todavía no marcaste ninguno.</p>`;

  const cuenta = new Map();
  for (const d of X.playa) cuenta.set(d.perfil_id, (cuenta.get(d.perfil_id) || 0) + 1);
  const filas = [...cuenta].filter(([id]) => X.perfiles.has(id))
    .sort((a, b) => b[1] - a[1] || X.perfiles.get(a[0]).apodo.localeCompare(X.perfiles.get(b[0]).apodo));
  const rk = $("#playaRanking");
  rk.replaceChildren();
  if (!filas.length) { rk.innerHTML = `<p class="x-muted">Nadie fue todavía. ¿Quién inaugura la arena?</p>`; return; }
  const medalla = ["🥇", "🥈", "🥉"];
  filas.forEach(([id, n], i) => {
    const p = X.perfiles.get(id);
    const li = document.createElement("li");
    if (id === X.me) li.className = "yo";
    const av = document.createElement("span");
    av.className = "x-av";
    av.append(avatarEl(p));
    li.innerHTML = `<span class="x-pos">${medalla[i] || i + 1}</span>`;
    li.append(av);
    li.insertAdjacentHTML("beforeend", `<span class="x-nom">${esc(p.apodo)}</span><b>${n}</b>`);
    rk.append(li);
  });
}

async function marcar(dia) {
  const { error } = await sb.from("dias_playa").insert({ perfil_id: X.me, dia });
  if (error && error.code !== "23505") { console.error(error); toast("No se pudo marcar. Probá de nuevo."); return false; }
  return true;
}
async function quitar(dia) {
  const { error } = await sb.from("dias_playa").delete().eq("perfil_id", X.me).eq("dia", dia);
  if (error) { console.error(error); toast("No se pudo quitar. Probá de nuevo."); return false; }
  return true;
}

/* ---------------- eventos ---------------- */
function bind() {
  $("#tagAI").addEventListener("click", () => { X.revelado = false; renderAI(); $("#aiSheet").showModal(); });
  $("#tagPlaya").addEventListener("click", () => { renderPlaya(); $("#playaSheet").showModal(); });
  for (const id of ["aiSheet", "playaSheet"]) {
    $("#" + id).addEventListener("click", e => {
      if (e.target === e.currentTarget || e.target.closest("[data-cerrar]")) e.currentTarget.close();
    });
  }
  $("#aiBox").addEventListener("click", e => {
    if (e.target.closest("#aiRevelar")) {
      X.revelado = true; renderAI();
      const r = $("#aiBox").getBoundingClientRect();
      burst(r.left + r.width / 2, r.top + 40, 90);
    } else if (e.target.closest("#aiOcultar")) { X.revelado = false; renderAI(); }
  });
  $("#playaHoy").addEventListener("click", async e => {
    const b = e.currentTarget; b.disabled = true;
    const hoy = hoyAR();
    const ok = b.dataset.marcado ? await quitar(hoy) : await marcar(hoy);
    b.disabled = false;
    if (ok && !b.dataset.marcado) { toast("¡Un día más de playa! 🏖️"); const r = b.getBoundingClientRect(); burst(r.left + r.width / 2, r.top, 80); }
    await cargarPlaya();
  });
  $("#playaForm").addEventListener("submit", async e => {
    e.preventDefault();
    const dia = $("#playaOtro").value;
    if (!dia) return;
    if (dia > hoyAR()) { toast("No se vale marcar días que todavía no pasaron 😏"); return; }
    if (dia < "2026-12-01") { toast("Solo cuentan los días desde diciembre."); return; }
    if (await marcar(dia)) { $("#playaOtro").value = ""; toast(`Marcado el ${fechaCorta(dia)} 🏖️`); }
    await cargarPlaya();
  });
  $("#playaMios").addEventListener("click", async e => {
    const c = e.target.closest("[data-dia]"); if (!c) return;
    if (await quitar(c.dataset.dia)) await cargarPlaya();
  });
  // La cuenta regresiva de la etiqueta cambia sola a la medianoche
  setInterval(() => { if (X.me) renderTags(); }, 60e3);
}
