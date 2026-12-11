// Helpers de UI compartidos. toast() y burst() vienen del script de la cuenta regresiva.
export const $ = (sel, root = document) => root.querySelector(sel);
export const toast = msg => (window.toast ? window.toast(msg) : console.log(msg));
export const burst = (x, y, n = 60) => window.burst?.(x, y, n);

export const esc = s =>
  String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Primer "carácter visible" (un emoji con modificadores cuenta como uno)
export function firstGrapheme(str) {
  const s = String(str ?? "").trim();
  if (!s) return "";
  if (window.Intl?.Segmenter) {
    const [first] = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s);
    return first?.segment ?? "";
  }
  return Array.from(s)[0];
}

const initial = apodo => (firstGrapheme(apodo) || "?").toUpperCase();

// Avatar de un perfil: emoji > foto de Google > inicial del apodo
export function avatarEl(p) {
  const el = document.createElement("span");
  el.className = "av";
  if (p?.emoji) {
    el.classList.add("av-emoji");
    el.textContent = p.emoji;
  } else if (p?.avatar_url) {
    const img = new Image();
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.onerror = () => { img.remove(); el.textContent = initial(p.apodo); };
    img.src = p.avatar_url;
    el.append(img);
  } else {
    el.textContent = initial(p?.apodo);
  }
  return el;
}
