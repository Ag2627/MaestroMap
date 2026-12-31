import { requireEnv } from "../config/env.js";
import { providerHttp, upstreamFailure } from "../utils/providerHttp.js";

export async function getFlightCost(origin, destination, currency = "INR") {
  const { TRAVELPAYOUTS_TOKEN } = requireEnv(["TRAVELPAYOUTS_TOKEN"]);
  const { data } = await providerHttp.get("https://api.travelpayouts.com/v1/prices/cheap", {
    params: { origin, destination, currency, token: TRAVELPAYOUTS_TOKEN },
  });
  if (!data?.data || data.success === false) throw upstreamFailure();
  const flights = Object.values(data.data[destination] ?? {});
  const available = flights.filter((flight) => Number.isFinite(flight?.price) && flight.price > 0);
  if (!available.length) return { price: null, info: "No flights found" };
  const cheapest = available.reduce((a, b) => a.price <= b.price ? a : b);
  return {
    price: cheapest.price, origin, destination, priceKind: "cached_search", verifiedLiveQuote: false,
    airline: cheapest.airline || "Unknown", departureDate: cheapest.departure_at || "Unknown",
  };
}
