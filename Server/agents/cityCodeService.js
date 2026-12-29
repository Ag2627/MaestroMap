import { ensureAmadeusToken } from "./hotelService.js";
import { providerHttp, upstreamFailure } from "../utils/providerHttp.js";

export async function getCityCode(cityName) {
  const token = await ensureAmadeusToken();
  const response = await providerHttp.get("https://test.api.amadeus.com/v1/reference-data/locations", {
    headers: { Authorization: `Bearer ${token}` },
    params: { keyword: cityName, subType: "CITY" },
  });
  if (!Array.isArray(response.data?.data)) throw upstreamFailure();
  const [city] = response.data.data;
  return city ? { cityCode: city.iataCode || city.cityCode, name: city.name, country: city.countryCode } : null;
}
