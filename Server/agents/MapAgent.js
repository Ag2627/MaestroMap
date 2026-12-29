import { createHash } from "node:crypto";
import { requireEnv } from "../config/env.js";
import { mapsModes } from "../domain/trip/primitives.js";
import { normalizeMaps, skippedMaps } from "../domain/trip/providerResults.js";
import { toLegacyRoutes } from "../domain/trip/legacyPlan.js";
import { ApiError } from "../utils/apiError.js";
import { agentFailure, agentHttpStatus, providerDeadline, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

function waypoint(place) {
  if (typeof place === "string") return { address: place };
  return place.coordinates ? { location: { latLng: place.coordinates } } : { address: place.name };
}

function identifyRoutes(routes, request) {
  const seen = new Map();
  return routes.map((route) => {
    const geometry = route?.polyline?.encodedPolyline;
    const fingerprint = geometry || [route?.distanceMeters, route?.duration, route?.description];
    const stable = createHash("sha256").update(JSON.stringify([request.travelMode, request.origin, request.destination, fingerprint]))
      .digest("hex").slice(0, 24);
    const count = (seen.get(stable) ?? 0) + 1;
    seen.set(stable, count);
    return { ...route, id: count === 1 ? `route-${stable}` : `route-${stable}-${count}` };
  });
}

export async function getMaps({ origin, destination, transportMode = "DRIVE" }, {
  signal = AbortSignal.timeout(providerDeadline()), http = providerHttp,
  getKey = () => requireEnv(["GOOGLE_MAPS_API_KEY"]).GOOGLE_MAPS_API_KEY,
} = {}) {
  if (!origin) return skippedMaps("origin_required", "Origin is required to fetch routes.");
  if (!mapsModes.includes(transportMode)) {
    return skippedMaps("transport_mode_unavailable", "No requested transport mode is available in the route planner.");
  }
  try {
    const request = { origin: waypoint(origin), destination: waypoint(destination), travelMode: transportMode, computeAlternativeRoutes: true };
    const response = await http.post("https://routes.googleapis.com/directions/v2:computeRoutes", request, {
      signal,
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": getKey(),
        "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description",
      },
    });
    if (!response.data || typeof response.data !== "object" || Array.isArray(response.data) ||
        (response.data.routes !== undefined && !Array.isArray(response.data.routes))) throw upstreamFailure();
    const routes = identifyRoutes(response.data.routes ?? [], request);
    const result = normalizeMaps({ status: "success", data: { routes } }, transportMode);
    if (transportMode === "TRANSIT") {
      result.assumptions = ["Transit uses the provider's current departure default. Operators, fares and service on trip dates are unverified."];
    }
    if (["WALK", "BICYCLE", "TWO_WHEELER"].includes(transportMode)) {
      result.warnings = ["The provider may lack complete paths for the selected mode."];
    }
    return result;
  } catch (error) {
    return normalizeMaps(agentFailure("MapsAgent", error), transportMode);
  }
}

// Standalone route planner keeps Google-style distance, duration and encoded polyline fields.
export async function getRoutes(origin, destination, travelMode, signal) {
  const result = await getMaps({ origin, destination, transportMode: travelMode }, { signal });
  if (result.status === "failure" || result.status === "skipped") {
    const status = result.status === "skipped" ? 400 : agentHttpStatus(result.reason.code);
    throw new ApiError(status, result.reason.code, result.reason.message);
  }
  return toLegacyRoutes(result);
}
