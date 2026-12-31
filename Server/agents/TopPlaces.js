import { searchOpenTripMap } from "../services/openTripMap.js";
import { requireEnv } from "../config/env.js";
import { providerHttp, asProviderError, providerDeadline } from "../utils/providerHttp.js";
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
      const places = await searchOpenTripMap({ lat: destination.lat, lon: destination.lon, radius, kinds: types, limit, enrich: true }, {
        signal: AbortSignal.timeout(providerDeadline()),
      });
      return res.json(places);
    }

    return res.status(400).json({ error: "Invalid provider" });
  } catch (err) {
    throw asProviderError(err);
  }
};
