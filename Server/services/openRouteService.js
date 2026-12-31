import { requireEnv } from "../config/env.js";
import { ApiError } from "../utils/apiError.js";
import { upstreamFailure } from "../utils/providerHttp.js";

const profiles = { DRIVE: "driving-car", WALK: "foot-walking", BICYCLE: "cycling-regular" };
export const orsAttribution = "Routing by openrouteservice (HeiGIT). Map data © OpenStreetMap contributors.";

function separationKm(a, b) {
  const radians = Math.PI / 180;
  const value = Math.sin((a.latitude - b.latitude) * radians / 2) ** 2 +
    Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) *
    Math.sin((a.longitude - b.longitude) * radians / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(value)));
}

export async function openRoutes({ origin, destination, transportMode }, { http, signal }) {
  const { ORS_API_KEY } = requireEnv(["ORS_API_KEY"]);
  const profile = profiles[transportMode];
  if (!profile) throw new ApiError(400, "transport_mode_unavailable", "This travel mode is unavailable with openrouteservice.");
  // The hosted alternative-routing limit is 100 km. Stay below it with
  // conservative straight-line headroom and never retry on provider rejection.
  const alternative = transportMode === "DRIVE" && separationKm(origin, destination) < 50;
  const body = {
    coordinates: [origin, destination].map(({ latitude, longitude }) => [longitude, latitude]),
    elevation: false, instructions: false,
    ...(alternative && { alternative_routes: { target_count: 2 } }),
  };
  const { data } = await http.post("https://api.heigit.org/openrouteservice/v2/directions/" + profile + "/json", body, {
    headers: { Authorization: ORS_API_KEY, "Content-Type": "application/json" }, signal,
    validateStatus: (status) => status === 200 || status === 404,
  });
  if ([2009, 2010].includes(data?.error?.code)) return [];
  if (!Array.isArray(data?.routes) || data.routes.length > 4) throw upstreamFailure();
  return data.routes.map(({ summary, geometry } = {}) => {
    const { distance, duration } = summary ?? {};
    if (!Number.isFinite(distance) || distance < 0 || !Number.isSafeInteger(Math.round(distance)) ||
        !Number.isFinite(duration) || duration < 0 || duration > Number.MAX_SAFE_INTEGER) throw upstreamFailure();
    return {
      distanceMeters: Math.round(distance), duration: duration + "s",
      ...(typeof geometry === "string" && { polyline: { encodedPolyline: geometry } }),
    };
  });
}
