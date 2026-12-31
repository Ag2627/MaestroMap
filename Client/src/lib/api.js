const configuredBase = import.meta.env?.VITE_API_BASE_URL?.trim();
export const API_BASE_URL = (configuredBase && !/^<[^>]+>$/.test(configuredBase)
  ? configuredBase
  : import.meta.env?.DEV ? "http://localhost:5000" : "").replace(/\/+$/, "");

export const SESSION_EXPIRED_EVENT = "maestromap:session-expired";

export async function apiFetch(path, options = {}) {
  const token = localStorage.getItem("token");
  if (!token) throw new Error("Sign in to continue.");
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Invalid API path.");
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${API_BASE_URL}${path}`, { ...options, headers, signal: options.signal ?? AbortSignal.timeout(45000) });
  if (!response.ok) {
    if (response.status === 401 && localStorage.getItem("token") === token) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    const body = await response.json().catch(() => null);
    const message = body?.message || "The request could not be completed.";
    const retry = response.headers.get("Retry-After");
    const error = new Error(response.status === 429 && retry ? `${message} Retry in ${retry}s.` : message);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return response;
}

export async function apiPost(path, body, { signal } = {}) {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal,
  });
  return response.json();
}

export async function listSavedTrips() {
  const limit = 100;
  const itineraries = [];
  for (let offset = 0; offset <= 10000; offset += limit) {
    const response = await apiFetch(`/itinerary/my-trips?limit=${limit}&offset=${offset}`);
    const { itineraries: page } = await response.json();
    itineraries.push(...page);
    if (page.length < limit) break;
  }
  return itineraries;
}

export function resolvePlacePhoto(photo) {
  return photo?.startsWith("/trip/place-photo?") ? `${API_BASE_URL}${photo}` : photo;
}
