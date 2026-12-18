import { sb, configured } from "./supabase.js";
import { $, toast, burst, avatarEl } from "./ui.js";
import { startInteracciones, stopInteracciones } from "./interacciones.js";
import { startExtras, stopExtras } from "./extras.js";
import { startFotos, stopFotos } from "./fotos.js";
import { startStrikes, stopStrikes } from "./strikes.js";
import { startMail, stopMail } from "./mail.js";

const TABS = ["cuenta", "encuestas", "preguntas", "asados"];
const EMOJIS = ["😎", "🤙", "🍺", "🧉", "🔥", "🌊", "🏖️", "🦀", "🐧", "🐋", "🥩", "⚽", "🎸", "🤠", "👽", "🦩", "🐒", "🍕"];

// Los que pueden entrar. Tienen que coincidir con supabase/usuarios.sql
// (el usuario de cada uno es su nombre en minúscula, sin tildes ni espacios).
const PIBES = ["Agus", "Colo", "Cusca", "Defi", "Fau", "Fran", "Gonza", "Gordo", "Grego", "Ivo",
  "Joaco", "La Chispa", "Lucas", "Paisa", "Pájaro", "Pepo", "Rambo", "Tomás", "Zote"];
const DOMINIO = "ya-estamos.app"; // dominio inventado: nunca se manda ningún mail
const usuario = nombre => nombre.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const LAST_KEY = "ya-estamos:ultimo"; // último nombre elegido en este celu

// state: loading | anon | member | offline
export const app = { state: "loading", tab: "cuenta", session: null, perfil: null };

/* ---------------- render ---------------- */
function render() {
  const { state, tab } = app;
  const member = state === "member";
  $("#tab-cuenta").hidden = member && tab !== "cuenta";
  for (const t of TABS.slice(1)) $(`#tab-${t}`).hidden = !(member && tab === t);
  $("#tabbar").hidden = !member;
  $("#loginbar").hidden = !(state === "anon" || state === "offline");
  $("#meBtn").hidden = !member;
  document.body.classList.toggle("has-dock", member || state === "anon" || state === "offline");

  document.querySelectorAll("#tabbar [data-tab]").forEach(a => {
    const on = a.dataset.tab === tab;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });

  const offline = state === "offline";
  $("#loginTxt").textContent = offline ? "Reintentar" : "Entrar";
  $("#loginHint").textContent = offline
    ? "No pude conectar con el servidor."
    : "Tu nombre y tu número de celu. Para votar, preguntar y anotarte a los asados.";

  if (member) {
    $("#meBtn").replaceChildren(avatarEl(app.perfil));
    $("#meBtn").setAttribute("aria-label", `Tu perfil: ${app.perfil.apodo}`);
  }
}

/* ---------------- router por #hash ---------------- */
const tabFromHash = () => {
  let h = location.hash.slice(1);
  try { h = decodeURIComponent(h); } catch {}
  return TABS.includes(h) ? h : "cuenta";
};

function onHashChange() {
  const t = tabFromHash();
  if (t === app.tab) return;
  app.tab = t;
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}

/* ---------------- sesión y perfil ---------------- */
let seq = 0;
async function applySession(session) {
  const my = ++seq;
  app.session = session;
  if (!session) {
    stopInteracciones(); stopExtras(); stopFotos(); stopStrikes(); stopMail();
    app.perfil = null;
    app.state = "anon";
    render();
    return;
  }
  if (app.state !== "member") { app.state = "loading"; render(); }

  const { data, error } = await sb
    .from("perfiles")
    .select("id, apodo, emoji, avatar_url, es_admin")
    .eq("id", session.user.id)
    .maybeSingle();
  if (my !== seq) return;

  if (error) {
    console.error(error);
    stopInteracciones(); stopExtras(); stopFotos(); stopStrikes(); stopMail();
    app.state = "offline";
  } else if (data) {
    app.perfil = data;
    app.state = "member";
  } else {
    // Cuenta sin perfil: no debería pasar (las crea usuarios.sql). Afuera.
    stopInteracciones(); stopExtras(); stopFotos(); stopStrikes(); stopMail();
    await sb.auth.signOut({ scope: "local" });
    if (my !== seq) return;
    app.session = null;
    app.state = "anon";
    toast("Tu usuario no está habilitado. Hablá con Gonza.");
  }
  render();
  if (app.state === "member") {
    startInteracciones(app.perfil);
    startExtras(app.perfil);
    startFotos(app.perfil);
    startStrikes(app.perfil);
    startMail(app.perfil);
    if (login.bienvenida) {
      login.bienvenida = false;
      toast(`Adentro, ${app.perfil.apodo} 🎉`);
      burst(innerWidth / 2, innerHeight / 3, 140);
    }
  }
}

async function logout() {
  $("#meSheet").close();
  await sb.auth.signOut({ scope: "local" });
  await applySession(null);
  toast("Saliste. Te esperamos de vuelta 👋");
}

/* ---------------- pantalla de entrada: nombre + celu ---------------- */
const login = { nombre: null, bienvenida: false };

function abrirLogin() {
  if (!configured) { toast("Falta configurar Supabase en js/config.js"); return; }
  if (app.state === "offline") { applySession(app.session); return; }
  let ultimo = null;
  try { ultimo = localStorage.getItem(LAST_KEY); } catch {}
  elegir(PIBES.includes(ultimo) ? ultimo : null);
  $("#lTel").value = "";
  errorLogin("");
  $("#loginSheet").showModal();
  if (login.nombre) $("#lTel").focus();
}

function armarNombres() {
  const cont = $("#lNombres");
  cont.replaceChildren(...PIBES.map(n => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = n;
    b.dataset.n = n;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", "false");
    b.addEventListener("click", () => { elegir(n); errorLogin(""); $("#lTel").focus(); });
    return b;
  }));
}

function elegir(nombre) {
  login.nombre = nombre;
  $("#lNombres").querySelectorAll("button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.n === nombre)));
  $("#lTelLbl").textContent = nombre ? `Celu de ${nombre}` : "Tu número de celu";
}

function errorLogin(msg) {
  const el = $("#lErr");
  el.textContent = msg;
  el.hidden = !msg;
}

async function entrar(e) {
  e.preventDefault();
  const tel = $("#lTel").value.replace(/\D/g, "");
  if (!login.nombre) { errorLogin("Tocá tu nombre primero."); return; }
  if (tel.length < 8) { errorLogin("Poné tu número completo, todo junto. Ej: 2804123456"); $("#lTel").focus(); return; }
  errorLogin("");

  const btn = $("#lSubmit");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Entrando…";
  const { data, error } = await sb.auth.signInWithPassword({
    email: `${usuario(login.nombre)}@${DOMINIO}`,
    password: tel,
  });
  btn.disabled = false;
  btn.textContent = label;

  if (error) {
    console.error(error);
    if (/invalid login credentials/i.test(error.message)) errorLogin(`Ese número no es el de ${login.nombre}. Fijate que esté completo, sin el 0 ni el 15.`);
    else if (error.status === 429) errorLogin("Muchos intentos. Esperá un minuto y probá de nuevo.");
    else errorLogin("No pude conectar. Probá de nuevo.");
    return;
  }
  try { localStorage.setItem(LAST_KEY, login.nombre); } catch {}
  $("#loginSheet").close();
  login.bienvenida = true; // el festejo lo hace applySession cuando termina de cargar el perfil
  applySession(data.session);
}

/* ---------------- hoja de perfil (con elección de emoji) ---------------- */
function openMe() {
  const p = app.perfil;
  $("#meAv").replaceChildren(avatarEl(p));
  $("#meName").textContent = p.apodo;
  $("#meMail").textContent = p.es_admin ? "👑 admin" : "";
  $("#meEmoji").querySelectorAll("button").forEach(b => b.setAttribute("aria-checked", String((b.dataset.v || null) === (p.emoji || null))));
  $("#meSheet").showModal();
}

function armarEmojis() {
  const cont = $("#meEmoji");
  const btns = EMOJIS.map(e => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = e; b.dataset.v = e;
    b.setAttribute("role", "radio"); b.setAttribute("aria-label", e);
    return b;
  });
  const sin = document.createElement("button");
  sin.type = "button"; sin.className = "sin"; sin.textContent = "Sin emoji"; sin.dataset.v = "";
  sin.setAttribute("role", "radio");
  cont.replaceChildren(...btns, sin);
  cont.addEventListener("click", async ev => {
    const b = ev.target.closest("button"); if (!b || !app.perfil) return;
    const emoji = b.dataset.v || null;
    const antes = app.perfil.emoji;
    app.perfil.emoji = emoji;
    openMe(); render();
    const { error } = await sb.from("perfiles").update({ emoji }).eq("id", app.perfil.id);
    if (error) {
      console.error(error);
      app.perfil.emoji = antes; openMe(); render();
      toast("No se pudo cambiar. Probá de nuevo.");
    }
  });
}

/* ---------------- arranque ---------------- */
function bindUI() {
  armarNombres();
  armarEmojis();
  $("#loginBtn").addEventListener("click", abrirLogin);
  $("#loginForm").addEventListener("submit", entrar);
  $("#lClose").addEventListener("click", () => $("#loginSheet").close());
  $("#loginSheet").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $("#meBtn").addEventListener("click", openMe);
  $("#meClose").addEventListener("click", () => $("#meSheet").close());
  $("#meSheet").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $("#logoutBtn").addEventListener("click", logout);
  // Tocar la pestaña activa = volver arriba
  document.querySelectorAll("#tabbar [data-tab]").forEach(a => a.addEventListener("click", e => {
    if (a.dataset.tab === app.tab) { e.preventDefault(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  }));
}

async function boot() {
  bindUI();
  app.tab = tabFromHash();
  addEventListener("hashchange", onHashChange);

  if (!configured) {
    console.warn("[YA ESTAMOS] Completá js/config.js con la URL y la anon key de Supabase.");
    app.state = "anon";
    render();
    return;
  }

  const { data: { session } } = await sb.auth.getSession();

  // Cambios de sesión (logout en otra pestaña, sesión vencida, etc.).
  // No se llama a Supabase dentro del callback: se difiere con setTimeout.
  sb.auth.onAuthStateChange((event, s) => {
    const prev = app.session?.user?.id ?? null;
    const next = s?.user?.id ?? null;
    if (event === "SIGNED_OUT" || prev !== next) setTimeout(() => applySession(s), 0);
    else app.session = s;
  });

  await applySession(session);
}

boot();
