import { requireEnv } from "../config/env.js";
import { readProviders } from "../config/providers.js";
import { providerHttp, upstreamFailure } from "../utils/providerHttp.js";

const base = "https://api.opentripmap.com/0.1/en/places";
export const openTripMapAttribution = "OpenTripMap POI data (ODbL), including data from OpenStreetMap contributors.";

export async function searchOpenTripMap({ lat, lon, radius = 5000, kinds = "interesting_places", limit = 20, enrich = false }, {
  signal, http = providerHttp, key = () => requireEnv(["OPENTRIP_API_KEY"]).OPENTRIP_API_KEY,
} = {}) {
  const apikey = key();
  const { data } = await http.get(base + "/radius", { params: { lat, lon, radius, kinds, limit, apikey }, signal });
  if (!Array.isArray(data?.features)) throw upstreamFailure();
  const places = data.features.slice(0, limit).flatMap((feature) => {
    const { properties, geometry } = feature ?? {};
    const { name, xid } = properties ?? {};
    const [longitude, latitude] = Array.isArray(geometry?.coordinates) ? geometry.coordinates : [];
    if (typeof name !== "string" || !name.trim() || typeof xid !== "string" || !/^[\w-]{1,100}$/.test(xid) ||
        !Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return [];
    return [{ name: name.trim(), xid, kinds: properties.kinds, dist: properties.dist, location: { lat: latitude, lng: longitude } }];
  }).sort((a, b) => (a.dist ?? Infinity) - (b.dist ?? Infinity));

  if (!places.length && data.features.length) throw upstreamFailure();

  if (enrich) {
    // Base listings remain useful when details fail or hit their smaller quota.
    // Two requests at a time and at most four per search.
    const attempts = places.slice(0, 4);
    for (let index = 0; index < attempts.length; index += 2) {
      await Promise.all(attempts.slice(index, index + 2).map(async (place) => {
        if (signal?.aborted) return;
        try {
          const { data: detail } = await http.get(base + "/xid/" + encodeURIComponent(place.xid), { params: { apikey }, signal });
          place.wikipedia = detail?.wikipedia;
          place.address = detail?.address;
          place.description = detail?.description;
          if (!readProviders().zeroCost) place.image = detail?.preview?.source;
        } catch {
          // Optional details never erase a usable base result.
        }
      }));
    }
  }
  return places.map((place) => ({ ...place, attribution: openTripMapAttribution }));
}
