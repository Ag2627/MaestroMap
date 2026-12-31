import { ConfigurationError, readEnv } from "./env.js";

function select(name, fallback, allowed, env) {
  const value = readEnv(name, env) ?? fallback;
  if (!allowed.includes(value)) throw new ConfigurationError(name + " must be one of " + allowed.join(", ") + ".");
  return value;
}

export function readProviders(env = process.env) {
  const profile = select("TRAVEL_PROVIDER_PROFILE", "legacy", ["legacy", "zero_cost"], env);
  const zeroCost = profile === "zero_cost";
  const weather = select("WEATHER_PROVIDER", zeroCost ? "open_meteo" : "open_weather", ["open_meteo", "open_weather"], env);
  const geocoding = select("GEOCODING_PROVIDER", zeroCost || weather === "open_meteo" ? "open_meteo" : "open_weather", ["open_meteo", "open_weather"], env);
  const routing = select("ROUTING_PROVIDER", zeroCost ? "openrouteservice" : "google", ["openrouteservice", "google"], env);
  if (zeroCost && (weather !== "open_meteo" || routing !== "openrouteservice")) {
    throw new ConfigurationError("The zero_cost profile requires Open-Meteo forecasts and openrouteservice routing.");
  }
  return { profile, zeroCost, weather, geocoding, routing };
}

export function routingModes(provider = readProviders().routing) {
  return provider === "openrouteservice" ? ["DRIVE", "WALK", "BICYCLE"]
    : ["DRIVE", "WALK", "BICYCLE", "TRANSIT", "TWO_WHEELER"];
}

const defaults = {
  open_meteo: [30, 1000, 4], open_weather: [20, 500, 4], openrouteservice: [20, 500, 3],
  google_routes: [15, 300, 3], google_places: [15, 300, 3], google_photos: [12, 150, 3],
  ticketmaster: [30, 500, 2], opentripmap: [35, 750, 3], opentripmap_detail: [20, 250, 2],
  travelpayouts: [10, 200, 2], gemini: [5, 50, 2], email: [5, 50, 2],
};

export function readUpstreamLimits(env = process.env, providers = readProviders(env)) {
  const raw = readEnv("PROVIDER_LIMITS", env);
  // Existing legacy deployments opt in. Selecting any new provider enables shared limits.
  if (!raw && env.MAESTROMAP_LIVE_MCP !== "1" && !providers.zeroCost && providers.weather === "open_weather" &&
      providers.geocoding === "open_weather" && providers.routing === "google") return null;
  let overrides = {};
  if (raw) {
    try { overrides = JSON.parse(raw); }
    catch { throw new ConfigurationError("PROVIDER_LIMITS must be a JSON object."); }
  }
  if (!overrides || Array.isArray(overrides) || typeof overrides !== "object" ||
      Object.entries(overrides).some(([name, limits]) => !Object.hasOwn(defaults, name) ||
        !Array.isArray(limits) || limits.length !== 3 ||
        limits.some((limit, i) => !Number.isInteger(limit) || limit < 1 || limit > [600, 10000, 20][i]))) {
    throw new ConfigurationError("PROVIDER_LIMITS entries must contain minute, daily and concurrency limits in supported ranges.");
  }
  return Object.fromEntries(Object.entries(defaults).map(([name, values]) => [name, overrides[name] ?? values]));
}

export function permitsUpstream(scope, providers, env = process.env) {
  if (!providers.zeroCost) return true;
  if (["google_routes", "google_places", "google_photos"].includes(scope)) return false;
  if (scope === "gemini") return readEnv("ITINERARY_AI_MODE", env) === "assisted";
  return true;
}
