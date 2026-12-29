import { requireEnv } from "../config/env.js";
import axios from "axios";

const AMADEUS_AUTH_URL = "https://test.api.amadeus.com/v1/security/oauth2/token";
const AMADEUS_BASE_URL = "https://test.api.amadeus.com/v1";
let accessToken = null;
let tokenExpiry = 0;

// Get new token
async function getAccessToken() {
  const { AMADEUS_CLIENT_ID, AMADEUS_CLIENT_SECRET } = requireEnv(["AMADEUS_CLIENT_ID", "AMADEUS_CLIENT_SECRET"]);
  const res = await axios.post(
    AMADEUS_AUTH_URL,
    new URLSearchParams({
      grant_type: "client_credentials",
      client_id: AMADEUS_CLIENT_ID,
      client_secret: AMADEUS_CLIENT_SECRET,
    }),
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  accessToken = res.data.access_token;
  // token lifetime in seconds
  tokenExpiry = Date.now() + res.data.expires_in * 1000 - 60000; // refresh 1 min early
  return accessToken;
}

// Ensure token exists and not expired
async function ensureToken() {
  if (!accessToken || Date.now() >= tokenExpiry) {
    return await getAccessToken();
  }
  return accessToken;
}

// Get hotel IDs by city
export async function getHotelsByCity(cityCode) {
  const token = await ensureToken();
  const res = await axios.get(`${AMADEUS_BASE_URL}/reference-data/locations/hotels/by-city`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { cityCode }
  });
  return res.data.data.map(h => h.hotelId);
}

// Get hotel offers (prices)
export async function getHotelOffers(hotelIds, checkIn, checkOut, adults = 1, currency = "USD") {
  const token = await ensureToken();
  const res = await axios.get("https://test.api.amadeus.com/v3/shopping/hotel-offers", {
    headers: { Authorization: `Bearer ${token}` },
    params: {
      hotelIds,
      checkInDate: checkIn,
      checkOutDate: checkOut,
      adults,
      currency
    }
  });
  return res.data;
}

