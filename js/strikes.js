// =====================================================================
//  ❌ Strikes: 3 faltas = prenda. Los ve todo el grupo, los pone el admin
//  (lo hace cumplir la RLS de supabase/strikes.sql, no esta pantalla).
//  Mientras no se corra ese SQL, la etiqueta no aparece.
// =====================================================================
import { sb } from "./supabase.js";
import { $, esc, toast, burst, avatarEl } from "./ui.js";

const PRENDA = "le toca prenda 🔥"; // cuál es, lo decide el grupo
const TOPE = 3;

const S = { me: null, admin: false, perfiles: new Map(), strikes: [], abierto: null, canal: null, bound: false };

const hoyAR = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
const fecha = iso => { const [, m, d] = iso.split("-"); return `${+d}/${+m}`; };
const activos = id => S.strikes.filter(s => s.perfil_id === id && !s.saldado_at);

/* ---------------- arranque / parada (los llama app.js) ---------------- */
export function startStrikes(perfil) {
  if (!S.bound) { bind(); S.bound = true; }
  S.me = perfil.id;
  S.admin = !!perfil.es_admin;
  $("#strikesAdmin").hidden = !S.admin;
  cargar();
  if (!S.canal) {
    S.canal = sb.channel("strikes")
      .on("postgres_changes", { event: "*", schema: "public", table: "strikes" }, () => cargarStrikes())
      .subscribe();
  }
}

export function stopStrikes() {
  if (S.canal) { sb.removeChannel(S.canal); S.canal = null; }
  S.me = null; S.admin = false; S.strikes = []; S.abierto = null;
  $("#tagStrikes").hidden = true;
  if ($("#strikesSheet").open) $("#strikesSheet").close();
}

/* ---------------- datos ---------------- */
async function cargar() {
  const { data, error } = await sb.from("perfiles").select("id, apodo, emoji, avatar_url").order("apodo");
  if (error) { console.error(error); return; }
  S.perfiles = new Map(data.map(p => [p.id, p]));
  // Las cuentas viejas de Google quedaron como "X (viejo ab)"
  $("#stQuien").replaceChildren(new Option("¿Quién?", ""),
    ...data.filter(p => !p.apodo.includes("(viejo")).map(p => new Option(p.apodo, p.id)));
  await cargarStrikes();
}

async function cargarStrikes() {
  const { data, error } = await sb.from("strikes")
    .select("id, perfil_id, motivo, dia, saldado_at").order("dia", { ascending: false }).order("created_at", { ascending: false });
  if (!S.me) return;
  if (error) { console.warn("[strikes]", error.message); return; }
  S.strikes = data;
  render();
}

/* ---------------- pantalla ---------------- */
function render() {
  const mios = activos(S.me).length;
  $("#tagStrikes").hidden = false;
  $("#tagStrikesN").textContent = `${mios}/${TOPE}`;
  $("#tagStrikes").setAttribute("aria-label", `Strikes: tenés ${mios} de ${TOPE}`);

  const ul = $("#strikesLista");
  const ids = [...new Set(S.strikes.map(s => s.perfil_id))].filter(id => S.perfiles.has(id))
    .sort((a, b) => activos(b).length - activos(a).length || S.perfiles.get(a).apodo.localeCompare(S.perfiles.get(b).apodo));
  if (!ids.length) { ul.innerHTML = `<li class="x-muted">Nadie tiene strikes. Por ahora se portan bien 😇</li>`; return; }
  ul.replaceChildren(...ids.map(fila));
}

function fila(id) {
  const p = S.perfiles.get(id);
  const n = activos(id).length;
  const debe = n >= TOPE;
  const li = document.createElement("li");
  li.className = "st-fila" + (debe ? " debe" : "");
  const d = document.createElement("details");
  d.open = S.abierto === id;
  d.dataset.id = id;
  const sum = document.createElement("summary");
  const av = document.createElement("span");
  av.className = "x-av";
  av.append(avatarEl(p));
  sum.append(av);
  const marcas = "❌".repeat(Math.min(n, TOPE)) + "⚪".repeat(Math.max(0, TOPE - n)) + (n > TOPE ? ` +${n - TOPE}` : "");
  sum.insertAdjacentHTML("beforeend",
    `<span class="x-nom">${esc(p.apodo)}</span><span class="st-marcas" role="img" aria-label="${n} de ${TOPE} strikes">${marcas}</span>`);
  d.append(sum);
  d.insertAdjacentHTML("beforeend", `<ul class="st-motivos">${S.strikes.filter(s => s.perfil_id === id).map(s =>
    `<li class="${s.saldado_at ? "saldado" : ""}"><b>${fecha(s.dia)}</b><span>${esc(s.motivo)}${s.saldado_at ? " · ✅ pagado" : ""}</span>${
      S.admin ? `<button type="button" data-borrar="${s.id}" aria-label="Sacar este strike">✕</button>` : ""}</li>`).join("")}</ul>`);
  li.append(d);
  if (debe) {
    li.insertAdjacentHTML("beforeend", `<p class="st-prenda">🚨 ${esc(p.apodo)} ${esc(PRENDA)}</p>${
      S.admin ? `<button type="button" class="btn st-cumplio" data-cumplio="${id}">✅ Ya cumplió</button>` : ""}`);
  }
  return li;
}

/* ---------------- acciones del admin ---------------- */
async function poner(e) {
  e.preventDefault();
  const perfil_id = $("#stQuien").value;
  const motivo = $("#stMotivo").value.trim();
  const dia = $("#stDia").value || hoyAR();
  if (!perfil_id) { toast("Elegí a quién va el strike."); return; }
  if (!motivo) { toast("Poné el motivo, que quede escrito."); $("#stMotivo").focus(); return; }
  if (dia > hoyAR()) { toast("No se vale un strike por algo que todavía no pasó 😏"); return; }
  const btn = $("#stPoner");
  btn.disabled = true;
  const { error } = await sb.from("strikes").insert({ perfil_id, motivo, dia });
  btn.disabled = false;
  if (error) { console.error(error); toast("No se pudo poner. Probá de nuevo."); return; }
  $("#strikesForm").reset();
  $("#stDia").value = hoyAR();
  S.abierto = perfil_id;
  await cargarStrikes();
  const n = activos(perfil_id).length, quien = S.perfiles.get(perfil_id).apodo;
  if (n >= TOPE) { toast(`¡${n} strikes! ${quien} ${PRENDA}`); burst(innerWidth / 2, innerHeight / 3, 120); }
  else toast(`Strike ${n} para ${quien} ❌`);
}

async function accion(e) {
  const borrar = e.target.closest("[data-borrar]");
  const cumplio = e.target.closest("[data-cumplio]");
  const b = borrar || cumplio;
  if (!b) return;
  if (borrar && !confirm("¿Sacar este strike? Se borra del todo.")) return;
  b.disabled = true;
  const { error } = borrar
    ? await sb.from("strikes").delete().eq("id", borrar.dataset.borrar)
    : await sb.rpc("cumplir_prenda", { quien: cumplio.dataset.cumplio });
  if (error) { console.error(error); b.disabled = false; toast("No se pudo. Probá de nuevo."); return; }
  toast(borrar ? "Strike sacado." : "Prenda cumplida. Arranca de nuevo 🧼");
  await cargarStrikes();
}

function bind() {
  $("#strikesRegla").textContent = `A los ${TOPE} strikes, ${PRENDA}`;
  $("#tagStrikes").addEventListener("click", () => {
    $("#stDia").max = hoyAR();
    $("#stDia").value = hoyAR();
    render();
    $("#strikesSheet").showModal();
  });
  $("#strikesSheet").addEventListener("click", e => {
    if (e.target === e.currentTarget || e.target.closest("[data-cerrar]")) e.currentTarget.close();
  });
  $("#strikesForm").addEventListener("submit", poner);
  $("#strikesLista").addEventListener("click", accion);
  // Recuerda cuál está abierto, para que no se cierre cuando se actualiza la lista
  $("#strikesLista").addEventListener("toggle", e => {
    const { id } = e.target.dataset;
    if (e.target.open) S.abierto = id; else if (S.abierto === id && e.target.isConnected) S.abierto = null;
  }, true);
}
