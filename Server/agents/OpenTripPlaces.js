import { requireEnv } from "../config/env.js";
import { providerHttp, asProviderError, providerDeadline, upstreamFailure } from "../utils/providerHttp.js";

const BASE = "https://api.opentripmap.com/0.1/en";

// Fetch places around lat/lon
async function getPlaces({ lat, lon, kinds = "interesting_places", radius = 5000, limit = 50, signal }) {
  const { OPENTRIP_API_KEY: API_KEY } = requireEnv(["OPENTRIP_API_KEY"]);

  const url = `${BASE}/places/radius`;
  const params = { lat, lon, kinds, radius, limit, apikey: API_KEY };

  const resp = await providerHttp.get(url, { params, signal });
  if (!Array.isArray(resp.data?.features)) throw upstreamFailure();
  return resp.data.features.slice(0, limit);
}

// Fetch details for a place by XID
async function getPlaceDetails(xid, signal) {
  const { OPENTRIP_API_KEY: API_KEY } = requireEnv(["OPENTRIP_API_KEY"]);
  const url = `${BASE}/places/xid/${encodeURIComponent(xid)}`;
  const params = { apikey: API_KEY };

  try {
    const resp = await providerHttp.get(url, { params, signal });
    return resp.data;
  } catch {
    return {};
  }
}

// Main controller
export async function OpenTripPlaces(req, res) {
  try {
    const { destination, radius = 5000, kinds = "interesting_places", limit = 100 } = req.body;

    const { lat, lon } = destination;
    const signal = AbortSignal.timeout(providerDeadline());

    const places = await getPlaces({
      lat: Number(lat),
      lon: Number(lon),
      kinds,
      radius: Number(radius),
      limit: Number(limit), signal
    });

    // Filter out empty names
    const filtered = places.filter(f => f.properties.name && f.properties.name.trim() !== "");

    // Map & fetch details
    const formatted = await Promise.all(
      filtered.map(async (feat, index) => {
        const props = feat.properties;
        const geom = feat.geometry;
        const basic = {
          name: props.name,
          kinds: props.kinds,
          location: { lat: geom.coordinates[1], lon: geom.coordinates[0] },
          xid: props.xid,
          dist: props.dist
        };

        const detail = index < 30 ? await getPlaceDetails(props.xid, signal) : {};
        basic.wikipedia = detail.wikipedia;
        basic.address = detail.address;
        basic.description = detail.description;
        if (detail.preview && detail.preview.source) basic.image = detail.preview.source;

        return basic;
      })
    );

    formatted.sort((a, b) => (a.dist || 0) - (b.dist || 0));
    res.json(formatted.slice(0, Number(limit)));

  } catch (err) {
    throw asProviderError(err);
  }
}
