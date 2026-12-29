import { requireEnv } from "../config/env.js";
import { providerHttp, upstreamFailure } from "../utils/providerHttp.js";

const AMADEUS_AUTH_URL = "https://test.api.amadeus.com/v1/security/oauth2/token";
const AMADEUS_BASE_URL = "https://test.api.amadeus.com/v1";
let accessToken = null;
let tokenExpiry = 0;
let pendingToken;

// Get new token
async function getAccessToken() {
  const { AMADEUS_CLIENT_ID, AMADEUS_CLIENT_SECRET } = requireEnv(["AMADEUS_CLIENT_ID", "AMADEUS_CLIENT_SECRET"]);
  const res = await providerHttp.post(
    AMADEUS_AUTH_URL,
    new URLSearchParams({
      grant_type: "client_credentials",
      client_id: AMADEUS_CLIENT_ID,
      client_secret: AMADEUS_CLIENT_SECRET,
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  const expiresIn = Number(res.data?.expires_in);
  if (typeof res.data?.access_token !== "string" || !res.data.access_token || !(expiresIn > 0)) throw upstreamFailure();
  accessToken = res.data.access_token;
  // token lifetime in seconds
  tokenExpiry = Date.now() + expiresIn * 1000 - 60000; // refresh 1 min early
  return accessToken;
}

// Ensure token exists and not expired
export async function ensureAmadeusToken() {
  if (accessToken && Date.now() < tokenExpiry) return accessToken;
  pendingToken ??= getAccessToken().finally(() => { pendingToken = undefined; });
  return pendingToken;
}

// Get hotel IDs by city
export async function getHotelsByCity(cityCode) {
  const token = await ensureAmadeusToken();
  const res = await providerHttp.get(`${AMADEUS_BASE_URL}/reference-data/locations/hotels/by-city`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { cityCode }
  });
  if (!Array.isArray(res.data?.data)) throw upstreamFailure();
  return res.data.data.map(h => h.hotelId);
}

// Get hotel offers (prices)
export async function getHotelOffers(hotelIds, checkIn, checkOut, adults = 1, currency = "USD") {
  const token = await ensureAmadeusToken();
  const res = await providerHttp.get("https://test.api.amadeus.com/v3/shopping/hotel-offers", {
    headers: { Authorization: `Bearer ${token}` },
    params: {
      hotelIds,
      checkInDate: checkIn,
      checkOutDate: checkOut,
      adults,
      currency
    }
  });
  if (!Array.isArray(res.data?.data)) throw upstreamFailure();
  return res.data;
}

