const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim();
export const API_BASE_URL = (configuredBase && !/^<[^>]+>$/.test(configuredBase)
  ? configuredBase
  : import.meta.env.DEV ? "http://localhost:5000" : "").replace(/\/+$/, "");

export function resolvePlacePhoto(photo) {
  return photo?.startsWith("/trip/place-photo?") ? `${API_BASE_URL}${photo}` : photo;
}
