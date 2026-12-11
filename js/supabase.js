import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

// Parámetros que puede traer la vuelta de OAuth. Con PKCE llega ?code=… en la query;
// los errores pueden venir en la query o en el #hash.
const AUTH_QUERY = ["code", "state", "error", "error_code", "error_description"];
const AUTH_HASH = ["access_token", "refresh_token", "expires_in", "token_type", "provider_token", "error", "error_code", "error_description"];

// Se lee ANTES de crear el cliente, para saber si esta carga es un callback de login.
export const authCallback = (() => {
  const q = new URLSearchParams(location.search);
  const h = new URLSearchParams(location.hash.slice(1));
  const hashIsAuth = AUTH_HASH.some(k => h.has(k));
  return {
    present: AUTH_QUERY.some(k => q.has(k)) || hashIsAuth,
    hadCode: q.has("code"),
    hashIsAuth,
    error: q.get("error_description") || h.get("error_description") || q.get("error") || h.get("error"),
  };
})();

export const configured =
  /^https:\/\/.+/.test(SUPABASE_URL) && !SUPABASE_URL.includes("TU-PROYECTO") &&
  !!SUPABASE_ANON_KEY && !SUPABASE_ANON_KEY.includes("TU-ANON-KEY");

export const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        flowType: "pkce",          // vuelve con ?code= (no con tokens en el #hash)
        persistSession: true,      // la sesión queda guardada en localStorage
        autoRefreshToken: true,    // y se renueva sola
        detectSessionInUrl: true,  // canjea el ?code= al cargar
        storageKey: "ya-estamos-auth",
      },
    })
  : null;

// Saca los parámetros de OAuth de la URL sin recargar. Mantiene el resto (por ej. ?hoy=…).
// Si se pasa una pestaña, la deja como #hash (para volver a donde estabas antes del login).
export function cleanAuthUrl(tab) {
  const url = new URL(location.href);
  AUTH_QUERY.forEach(k => url.searchParams.delete(k));
  const hash = tab ? "#" + tab : authCallback.hashIsAuth ? "" : url.hash;
  history.replaceState(history.state, "", url.pathname + url.search + hash);
}
