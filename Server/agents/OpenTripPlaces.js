import { providerDeadline } from "../utils/providerHttp.js";
import { searchOpenTripMap } from "../services/openTripMap.js";

export async function OpenTripPlaces(req, res) {
  const { destination, radius, kinds, limit } = req.body;
  const places = await searchOpenTripMap({ lat: destination.lat, lon: destination.lon, radius, kinds, limit, enrich: true }, {
    signal: AbortSignal.timeout(providerDeadline()),
  });
  res.json(places);
}
