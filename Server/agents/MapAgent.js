import { requireEnv } from "../config/env.js";
import { agentFailure, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

function waypoint(place) {
  if (typeof place === "string") return { address: place };
  return place.coordinates ? { location: { latLng: place.coordinates } } : { address: place.name };
}

export async function getRoutes(origin, destination, travelMode = "DRIVE", signal) {
  const { GOOGLE_MAPS_API_KEY } = requireEnv(["GOOGLE_MAPS_API_KEY"]);
  const response = await providerHttp.post(
    "https://routes.googleapis.com/directions/v2:computeRoutes",
    { origin: waypoint(origin), destination: waypoint(destination), travelMode, computeAlternativeRoutes: true },
    {
      signal,
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": GOOGLE_MAPS_API_KEY,
        "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description",
      },
    },
  );
  if (!response.data || typeof response.data !== "object" || Array.isArray(response.data) ||
      (response.data.routes !== undefined && !Array.isArray(response.data.routes))) throw upstreamFailure();
  return { routes: response.data.routes ?? [] };
}

export async function mapAgent(origin, destination, travelMode, signal) {
  try {
    return { agent: "MapsAgent", status: "success", data: await getRoutes(origin, destination, travelMode, signal) };
  } catch (error) {
    return agentFailure("MapsAgent", error);
  }
}
