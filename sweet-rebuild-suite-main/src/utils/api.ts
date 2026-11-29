import axios from "axios";
import { jwtDecode } from "jwt-decode";

const ACCESS_KEY = "gst_access_token";
const REFRESH_KEY = "gst_refresh_token";
// The page's failing requests all wait on one renewal: one that hangs mustn't hold them for ever (review of D-09).
const REFRESH_TIMEOUT_MS = 20_000;
// How long a refused renewal waits for another tab's new pair before it ends the session (review of D-09).
const OTHER_TAB_GRACE_MS = 1_500;

// Create an Axios instance for API requests
const api = axios.create({
  baseURL: "/api/",
  headers: {
    "Content-Type": "application/json",
  },
});

// Request interceptor to attach JWT token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem(ACCESS_KEY);
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // Let browser set Content-Type for FormData (multipart/form-data with boundary)
    if (config.data instanceof FormData) {
      delete config.headers["Content-Type"];
    }
    return config;
  },
  (error) => Promise.reject(error)
);

/** Whose a token is (its `user_id` claim, as SimpleJWT writes it), or null when it can't be read. */
function accountOf(token: string | null): string | null {
  if (!token) return null;
  try {
    const id = jwtDecode<{ user_id?: string | number }>(token).user_id;
    return id === undefined || id === null ? null : String(id);
  } catch {
    return null;
  }
}

/** Both tokens read, and one account's: the token says whose it is, not the order another tab writes its keys in. */
function samePerson(token: string | null, other: string | null): boolean {
  const id = accountOf(token);
  return id !== null && id === accountOf(other);
}

/**
 * Keep the fresh pair a password change hands back to the device that made it (D-24): the server ends every session
 * the person has, this one's old tokens included. Kept only while the same person is still signed in here.
 */
export function keepTokens(access: string, refresh: string) {
  if (!samePerson(localStorage.getItem(ACCESS_KEY), access)) return;
  localStorage.setItem(ACCESS_KEY, access);
  localStorage.setItem(REFRESH_KEY, refresh);
  api.defaults.headers.common["Authorization"] = `Bearer ${access}`;
}

/**
 * Sign out, on the server too (R4, S2): the refresh token is blacklisted, so a copy of it (the counter PC's, say)
 * renews nothing afterwards. Not waited on: the browser signs out at once, answer or not. `keepalive`, so the page
 * going to /login doesn't cancel it; outside the 401 interceptor, as the refresh is.
 */
export function endSession(refresh: string | null) {
  if (!refresh) return;
  // Offline, or over already: the token runs out by itself.
  axios.post("/api/token/blacklist/", { refresh }, { adapter: "fetch", fetchOptions: { keepalive: true } })
    .catch(() => {});
}

/**
 * The one refresh that every request failing with a 401 meanwhile waits on (D-09). Rotation is ON server-side: each
 * refresh returns a NEW refresh token and blacklists the one it was sent. When each of a page's requests refreshed on
 * its own, all but the first were refused, and a refusal that came back first signed the person out.
 */
let refreshing: Promise<string | null> | null = null;
// The saves waiting on that refresh: when it ends the session, their work wasn't saved (W-10).
let savesWaiting = 0;

/** A request that writes: a save, a delete. */
const writes = (config?: { method?: string }) => !["get", "head", "options"].includes((config?.method || "get").toLowerCase());

/**
 * The session has ended: to the sign-in page, which goes back to this page after (W-10). It went there with no word,
 * and back home. A save the end stopped, or a form with changes on it (`data-unsaved`), is work that wasn't saved, and
 * the sign-in page says so first.
 */
function toSignIn(saveStopped: boolean) {
  if (window.location.pathname === "/login") return;
  const params = new URLSearchParams();
  const here = window.location.pathname + (window.location.search || "");
  if (here !== "/") params.set("next", here);
  if (saveStopped || document.querySelector("[data-unsaved]")) params.set("unsaved", "1");
  const query = params.toString();
  window.location.href = query ? `/login?${query}` : "/login";
}

/** A new access token for the person signed in here, or null when their session has ended. */
async function refreshAccess(): Promise<string | null> {
  const sent = localStorage.getItem(REFRESH_KEY);
  // The person the failing requests went out as (review of D-09: not gst_last_user, which another tab's sign-in
  // writes after its tokens).
  const startedAs = localStorage.getItem(ACCESS_KEY);
  let data: { access: string; refresh?: string } | null = null;
  // Only the server's "no" to this token ends the session: the refresh view says it with a 400 or a 401 (spent,
  // expired, an account turned off, a password changed). No answer (a dropped connection, the time limit) and any other
  // answer (a proxy's 408, the throttle's 429, a 5xx) keep both tokens, and the next request tries again (review).
  let refused = false;
  try {
    ({ data } = await axios.post("/api/token/refresh/", { refresh: sent }, { timeout: REFRESH_TIMEOUT_MS }));
  } catch (e) {
    const status = (e as { response?: { status?: number } }).response?.status;
    refused = status === 400 || status === 401;
  }
  // Refused while the tokens here are still the ones it sent: another tab of this person's may have spent the same
  // token a moment earlier, and not have stored its new pair yet. Give it time to land before ending the session.
  if (refused && localStorage.getItem(REFRESH_KEY) === sent) {
    await new Promise((resolve) => setTimeout(resolve, OTHER_TAB_GRACE_MS));
  }
  if (localStorage.getItem(REFRESH_KEY) !== sent) {
    // The tokens here changed while it was out: another tab refreshed them (its refresh with the same token got there
    // first, so this one was refused), or someone signed in or out (review of G7, round 2). This answer keeps nothing;
    // the requests go on with the stored token only while it is still this person's.
    const stored = localStorage.getItem(ACCESS_KEY);
    return stored && localStorage.getItem(REFRESH_KEY) && samePerson(stored, startedAs) ? stored : null;
  }
  if (!data) {
    if (!refused) return null;
    // Refused, and still this session's tokens: it has ended.
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    toSignIn(savesWaiting > 0);
    return null;
  }
  localStorage.setItem(ACCESS_KEY, data.access);
  // Not storing the new refresh token would log the user out on the second refresh of every session.
  if (data.refresh) {
    localStorage.setItem(REFRESH_KEY, data.refresh);
  }
  api.defaults.headers.common["Authorization"] = `Bearer ${data.access}`;
  return data.access;
}

// Response interceptor: an expired access token is refreshed once, and the request sent again with the new one.
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (error.response?.status === 401 && !originalRequest._retry && originalRequest.url !== "token/") {
      originalRequest._retry = true;
      // Renewed since this request went out (a renewal that finished just before its 401 came back, or another tab):
      // it goes again with the newer token when that is the same person's, without spending the refresh token again;
      // someone else's token isn't this request's to use (review of D-09).
      const sentWith = String(originalRequest.headers?.Authorization ?? "").replace(/^Bearer /, "") || null;
      const stored = localStorage.getItem(ACCESS_KEY);
      if (stored && stored !== sentWith) {
        if (!samePerson(stored, sentWith)) return Promise.reject(error);
        originalRequest.headers["Authorization"] = `Bearer ${stored}`;
        return api(originalRequest);
      }
      if (localStorage.getItem(REFRESH_KEY)) {
        const save = writes(originalRequest);
        if (save) savesWaiting += 1;
        refreshing ??= refreshAccess().finally(() => { refreshing = null; });
        const access = await refreshing.finally(() => { if (save) savesWaiting -= 1; });
        if (access) {
          originalRequest.headers["Authorization"] = `Bearer ${access}`;
          return api(originalRequest);
        }
      } else {
        localStorage.removeItem(ACCESS_KEY);
        toSignIn(writes(originalRequest));
      }
    }
    return Promise.reject(error);
  }
);

export default api;
