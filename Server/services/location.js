import { readEnv } from "../config/env.js";
import { collectedSource, resolvedLocationSchema } from "../domain/trip/results.js";
import { agentFailure, providerDeadline, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

export const openWeatherKey = () => readEnv("OPENWEATHER_API_KEY");
export const namedLocation = (place) => typeof place === "string" ? { name: place } : place;

export function geocodingSignal(signal, budget = providerDeadline()) {
  const deadline = AbortSignal.timeout(Math.max(1, Math.floor(budget / 2)));
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

export async function resolveLocation(input, {
  signal = geocodingSignal(), http = providerHttp, getKey = openWeatherKey,
} = {}) {
  const place = namedLocation(input);
  if (place.coordinates) {
    return {
      status: "resolved",
      location: { ...place, source: collectedSource("user", "supplied_coordinates") },
      sources: [],
    };
  }

  const sources = [];
  const appid = getKey();
  if (!appid) return {
    status: "failure", sources,
    reason: { code: "configuration_missing", message: "Missing configuration: OPENWEATHER_API_KEY." },
  };

  try {
    const { data } = await http.get("https://api.openweathermap.org/geo/1.0/direct", {
      params: { q: place.name, limit: 5, appid }, signal,
    });
    const source = collectedSource("OpenWeatherMap", "geocoding");
    sources.push(source);
    if (!Array.isArray(data)) throw upstreamFailure();

    const unique = new Map();
    for (const row of data) {
      const candidate = {
        name: typeof row?.name === "string" && row.name.trim() ? row.name.trim().slice(0, 160) : place.name,
        coordinates: { latitude: row?.lat, longitude: row?.lon },
        ...(/^[A-Z]{2}$/.test(row?.country ?? "") && { countryCode: row.country }),
        source,
      };
      if (resolvedLocationSchema.validate(candidate, { convert: false }).error) continue;
      const key = `${row.lat},${row.lon}`;
      const samePoint = unique.get(key);
      if (samePoint?.countryCode && candidate.countryCode && samePoint.countryCode !== candidate.countryCode) {
        return ambiguous(sources);
      }
      if (!samePoint || !samePoint.countryCode) unique.set(key, candidate);
    }
    if (unique.size > 1) return ambiguous(sources);
    if (!unique.size && data.length) throw upstreamFailure();
    if (!unique.size) return {
      status: "unavailable", sources,
      reason: { code: "location_not_found", message: "No coordinates matched the requested location." },
    };

    const [location] = unique.values();
    const requestedCity = place.name.split(",")[0].trim().toLowerCase();
    const warnings = location.name.toLowerCase() !== requestedCity
      ? ["The geocoder returned a different place name. The request label and provider label are retained separately."]
      : [];
    return { status: "resolved", location, sources, warnings };
  } catch (error) {
    const failure = agentFailure("Geocoder", error);
    return {
      status: "failure", sources,
      reason: { code: failure.code, message: failure.error_message },
    };
  }
}

function ambiguous(sources) {
  return {
    status: "ambiguous", sources,
    reason: { code: "location_ambiguous", message: "More than one location matched. Qualify the place name or supply coordinates." },
  };
}
