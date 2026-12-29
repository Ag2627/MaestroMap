import { getCityCode } from "../agents/cityCodeService.js";
import { ApiError } from "../utils/apiError.js";

export async function fetchCityCode(req, res) {
  const city = await getCityCode(req.body.city);
  if (!city) throw new ApiError(404, "city_not_found", "City not found.");
  res.json(city);
}
