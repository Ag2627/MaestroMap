import { requireEnv } from "../config/env.js";
import { agentFailure, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

const DAY_MS = 86400000;

export default async function weatherAgent(destination, startDate, endDate, signal) {
  const success = (location, forecast) => ({ agent: "WeatherAgent", status: "success", data: { location, forecast } });
  try {
    const { OPENWEATHER_API_KEY: appid } = requireEnv(["OPENWEATHER_API_KEY"]);
    const geo = await providerHttp.get("https://api.openweathermap.org/geo/1.0/direct", {
      params: { q: destination, limit: 1, appid }, signal,
    });
    if (!Array.isArray(geo.data)) throw upstreamFailure();
    if (!geo.data.length) return success(null, []);
    const { lat, lon, name, country } = geo.data[0];
    const location = { lat, lon, name, country };
    const params = { lat, lon, appid, units: "metric" };
    const start = new Date(startDate);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const daysUntilTrip = (start - today) / DAY_MS;

    if (daysUntilTrip >= 0 && daysUntilTrip <= 16) {
      const { data } = await providerHttp.get("https://api.openweathermap.org/data/2.5/forecast/daily", {
        params: { ...params, cnt: 16 }, signal,
      });
      if (!Array.isArray(data?.list)) throw upstreamFailure();
      return success(location, data.list.map((day) => ({
        date: new Date(day.dt * 1000).toISOString().slice(0, 10),
        tempMin: day.temp.min,
        tempMax: day.temp.max,
        description: day.weather[0].description,
      })).filter(({ date }) => date >= startDate && date <= endDate));
    }

    const { data } = await providerHttp.get("https://api.openweathermap.org/data/2.5/climate/month", { params, signal });
    if (!Array.isArray(data?.list)) throw upstreamFailure();
    const days = (Date.parse(endDate) - start) / DAY_MS + 1;
    const forecast = Array.from({ length: days }, (_, index) => {
      const day = new Date(start.getTime() + index * DAY_MS);
      const temp = data.list[day.getUTCMonth()]?.temp;
      if (!Number.isFinite(temp?.average_min) || !Number.isFinite(temp?.average_max)) return null;
      return {
        date: day.toISOString().slice(0, 10),
        tempMin: temp.average_min,
        tempMax: temp.average_max,
        description: `Historical monthly average ${Math.round(temp.average_min)}?C to ${Math.round(temp.average_max)}?C`,
      };
    }).filter(Boolean);
    return success(location, forecast);
  } catch (error) {
    return agentFailure("WeatherAgent", error);
  }
}
