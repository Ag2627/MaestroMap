import { requireEnv } from "../config/env.js";
import { providerHttp, asProviderError, providerDeadline, upstreamFailure } from "../utils/providerHttp.js";
import { googlePlaceResults } from "../utils/placeResults.js";
import { placePhotoPath } from "./PlacePhoto.js";

// ---------------- Google Places ----------------
async function fetchGooglePlaces({ lat, lon, radius = 5000, types = ["tourist_attraction"], sort = "rating", limit = 100, apiKey }) {
  let allPlaces = [];
  const signal = AbortSignal.timeout(providerDeadline());

  for (const type of types) {
    const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json`;
    const params = { location: `${lat},${lon}`, radius, type, key: apiKey };
    const res = await providerHttp.get(url, { params, signal });
    allPlaces = allPlaces.concat(googlePlaceResults(res.data));
  }

  // Sort
  if (sort === "rating") allPlaces.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  if (sort === "popularity") allPlaces.sort((a, b) => (b.user_ratings_total || 0) - (a.user_ratings_total || 0));

  // Limit & format
  return allPlaces.slice(0, limit).map(p => ({
    name: p.name,
    rating: p.rating || "N/A",
    reviews: p.user_ratings_total || 0,
    address: p.vicinity || "",
    location: p.geometry?.location || {},
    photo: placePhotoPath(p.photos?.[0]?.photo_reference)
  }));
}

// ---------------- OpenTripMap ----------------
const OTM_BASE = "https://api.opentripmap.com/0.1/en";

async function fetchOTMPlaces({ lat, lon, kinds = "interesting_places", radius = 5000, limit = 20, apiKey }) {
  const radiusUrl = `${OTM_BASE}/places/radius`;
  const params = { lat, lon, kinds, radius, limit, apikey: apiKey };
  const signal = AbortSignal.timeout(providerDeadline());
  const resp = await providerHttp.get(radiusUrl, { params, signal });
  if (!Array.isArray(resp.data?.features)) throw upstreamFailure();
  const features = resp.data.features.slice(0, limit);

  const formatted = await Promise.all(
    features.filter(f => f.properties.name && f.properties.name.trim() !== "").map(async (feat, index) => {
      const { properties: props, geometry: geom } = feat;
      const basic = {
        name: props.name,
        kinds: props.kinds,
        location: { lat: geom.coordinates[1], lon: geom.coordinates[0] },
        xid: props.xid,
        dist: props.dist
      };
      if (index >= 30) return basic;
      // Fetch optional details for a bounded subset.
      try {
        const detailResp = await providerHttp.get(`${OTM_BASE}/places/xid/${encodeURIComponent(props.xid)}`, { params: { apikey: apiKey }, signal });
        const detail = detailResp.data;
        basic.wikipedia = detail.wikipedia;
        basic.address = detail.address;
        basic.description = detail.description;
        if (detail.preview && detail.preview.source) basic.image = detail.preview.source;
      } catch {
        // Keep the base result when optional enrichment is unavailable.
      }
      return basic;
    })
  );

  return formatted.slice(0, limit);
}

// ---------------- Main Controller ----------------
export const TopPlaces = async (req, res) => {
  try {
    const { provider = "google", destination, radius = 5000, types = "tourist_attraction", sort = "rating", limit = 50 } = req.body;

    if (provider === "google") {
      const { GOOGLE_MAPS_API_KEY: apiKey } = requireEnv(["GOOGLE_MAPS_API_KEY"]);
      const typeArray = types.split(",");
      const places = await fetchGooglePlaces({ lat: destination.lat, lon: destination.lon, radius, types: typeArray, sort, limit, apiKey });
      return res.json(places);
    }

    if (provider === "opentripmap") {
      const { OPENTRIP_API_KEY: apiKey } = requireEnv(["OPENTRIP_API_KEY"]);
      const places = await fetchOTMPlaces({ lat: destination.lat, lon: destination.lon, radius, kinds: types, limit, apiKey });
      return res.json(places);
    }

    return res.status(400).json({ error: "Invalid provider" });
  } catch (err) {
    throw asProviderError(err);
  }
};
