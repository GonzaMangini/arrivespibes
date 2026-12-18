// =====================================================================
//  ✉️ Mail de cada uno. Lo ven solo su dueño y el admin (RLS de supabase/emails.sql).
//  Mientras no se corra ese SQL, los botones no aparecen.
// =====================================================================
import { sb } from "./supabase.js";
import { $, toast } from "./ui.js";

const M = { me: null, admin: false, mio: null, emails: new Map(), perfiles: [], bound: false };

export function startMail(perfil) {
  if (!M.bound) { bind(); M.bound = true; }
  M.me = perfil.id;
  M.admin = !!perfil.es_admin;
  cargar();
}

export function stopMail() {
  M.me = null; M.admin = false; M.mio = null; M.emails = new Map(); M.perfiles = [];
  $("#mailAviso").hidden = $("#mailPerfil").hidden = $("#mailAdmin").hidden = true;
  $("#mailTxt").value = $("#mailLista").textContent = $("#mailFaltan").textContent = "";
  if ($("#mailSheet").open) $("#mailSheet").close();
}

async function cargar() {
  const yo = M.me;
  const [e, p] = await Promise.all([
    sb.from("emails").select("perfil_id, email"),
    M.admin ? sb.from("perfiles").select("id, apodo").order("apodo") : { data: [] },
  ]);
  if (yo !== M.me) return;
  if (e.error || p.error) { console.warn("[mail]", (e.error || p.error).message); return; }
  M.emails = new Map(e.data.map(x => [x.perfil_id, x.email]));
  M.mio = M.emails.get(yo) ?? null;
  M.perfiles = p.data.filter(x => !x.apodo.includes("(viejo")); // cuentas viejas de Google
  render();
}

function render() {
  $("#mailAviso").hidden = !!M.mio;
  $("#mailPerfil").hidden = false;
  $("#mailPerfil").textContent = M.mio ? "✉️ Cambiar mi mail" : "✉️ Agregar mi mail";
  $("#mailBorrar").hidden = !M.mio;
  $("#mailAdmin").hidden = !M.admin;
  if (!M.admin) return;
  const con = M.perfiles.filter(p => M.emails.has(p.id));
  const sin = M.perfiles.filter(p => !M.emails.has(p.id));
  $("#mailCuenta").textContent = `Cargados: ${con.length} de ${M.perfiles.length} (esto lo ves solo vos)`;
  $("#mailLista").replaceChildren(...con.map(p => {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = p.apodo;
    li.append(b, " " + M.emails.get(p.id));
    return li;
  }));
  $("#mailFaltan").textContent = sin.length ? `Faltan: ${sin.map(p => p.apodo).join(", ")}` : "¡Están todos! 🎉";
  $("#mailCopiar").hidden = !con.length;
}

function abrir() {
  if ($("#meSheet").open) $("#meSheet").close();
  $("#mailTxt").value = M.mio ?? "";
  $("#mailErr").hidden = true;
  $("#mailSheet").showModal();
  if (M.admin) cargar(); // por si alguien lo cargó recién
}

function error(msg) { $("#mailErr").textContent = msg; $("#mailErr").hidden = false; }

async function guardar(e) {
  e.preventDefault();
  const email = $("#mailTxt").value.trim().toLowerCase();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) { error("Fijate que el mail esté completo. Ej: nombre@gmail.com"); return; }
  const b = $("#mailGuardar");
  b.disabled = true;
  const { error: err } = await sb.from("emails").upsert({ perfil_id: M.me, email });
  b.disabled = false;
  if (err) { console.error(err); error("No se pudo guardar. Probá de nuevo."); return; }
  $("#mailSheet").close();
  toast("¡Mail guardado! ✉️");
  await cargar();
}

async function borrar() {
  if (!confirm("¿Borrar tu mail?")) return;
  const { error: err } = await sb.from("emails").delete().eq("perfil_id", M.me);
  if (err) { console.error(err); error("No se pudo borrar. Probá de nuevo."); return; }
  $("#mailSheet").close();
  toast("Mail borrado.");
  await cargar();
}

async function copiar() {
  const txt = M.perfiles.filter(p => M.emails.has(p.id)).map(p => M.emails.get(p.id)).join(", ");
  try { await navigator.clipboard.writeText(txt); toast("Mails copiados 📋"); }
  catch { toast("No se pudo copiar. Mantené apretado sobre la lista y copiala."); }
}

function bind() {
  $("#mailAviso").addEventListener("click", abrir);
  $("#mailPerfil").addEventListener("click", abrir);
  $("#mailForm").addEventListener("submit", guardar);
  $("#mailBorrar").addEventListener("click", borrar);
  $("#mailCopiar").addEventListener("click", copiar);
  $("#mailSheet").addEventListener("click", e => {
    if (e.target === e.currentTarget || e.target.closest("[data-cerrar]")) e.currentTarget.close();
  });
}
