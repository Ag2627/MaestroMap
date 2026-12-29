import { requireEnv } from "../config/env.js";
import { DAY_MS, inclusiveTripDays } from "../domain/trip/primitives.js";
import { collectedSource } from "../domain/trip/results.js";
import { agentFailure, providerHttp, upstreamFailure } from "../utils/providerHttp.js";

export async function collectWeather(destination, startDate, endDate, signal) {
  const place = typeof destination === "string" ? { name: destination } : destination;
  const metadata = { sources: [] };
  const success = (location, forecast) => ({ agent: "WeatherAgent", status: "success", data: { location, forecast }, metadata });

  try {
    const { OPENWEATHER_API_KEY: appid } = requireEnv(["OPENWEATHER_API_KEY"]);
    let location;
    if (place.coordinates) {
      location = { name: place.name, lat: place.coordinates.latitude, lon: place.coordinates.longitude };
    } else {
      const geo = await providerHttp.get("https://api.openweathermap.org/geo/1.0/direct", {
        params: { q: place.name, limit: 1, appid }, signal,
      });
      metadata.locationSource = collectedSource("OpenWeatherMap", "geocoding");
      metadata.sources.push(metadata.locationSource);
      if (!Array.isArray(geo.data)) throw upstreamFailure();
      if (!geo.data.length) return success(null, []);
      const { lat, lon, name, country } = geo.data[0] ?? {};
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
        throw upstreamFailure();
      }
      location = { lat, lon, name: name || place.name, country };
    }
    metadata.location = location;
    const { lat, lon } = location;
    const params = { lat, lon, appid, units: "metric" };
    const start = new Date(startDate);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const daysUntilTrip = (start - today) / DAY_MS;

    if (daysUntilTrip >= 0 && daysUntilTrip <= 16) {
      const { data } = await providerHttp.get("https://api.openweathermap.org/data/2.5/forecast/daily", {
        params: { ...params, cnt: 16 }, signal,
      });
      metadata.kind = "forecast";
      metadata.sources.push(collectedSource("OpenWeatherMap", "daily_forecast"));
      if (!Array.isArray(data?.list)) throw upstreamFailure();
      const days = [];
      let invalidDates = 0;
      for (const day of data.list) {
        const target = new Date(day?.dt * 1000);
        if (!Number.isFinite(day?.dt) || !Number.isFinite(target.getTime())) {
          invalidDates++;
          continue;
        }
        const forecastForAt = target.toISOString();
        const date = forecastForAt.slice(0, 10);
        if (date < startDate || date > endDate) continue;
        days.push({
          date, forecastForAt, tempMin: day.temp?.min, tempMax: day.temp?.max,
          description: day.weather?.[0]?.description,
        });
      }
      metadata.invalidDates = invalidDates;
      if (invalidDates > 0 && invalidDates === data.list.length) throw upstreamFailure();
      return success(location, days);
    }

    const { data } = await providerHttp.get("https://api.openweathermap.org/data/2.5/climate/month", { params, signal });
    metadata.kind = "climate_estimate";
    metadata.sources.push(collectedSource("OpenWeatherMap", "monthly_climate"));
    if (!Array.isArray(data?.list)) throw upstreamFailure();
    const forecast = Array.from({ length: inclusiveTripDays(startDate, endDate) }, (_, index) => {
      const day = new Date(start.getTime() + index * DAY_MS);
      const temp = data.list[day.getUTCMonth()]?.temp;
      if (!Number.isFinite(temp?.average_min) || !Number.isFinite(temp?.average_max)) return null;
      return {
        date: day.toISOString().slice(0, 10),
        climateMonth: day.getUTCMonth() + 1,
        tempMin: temp.average_min,
        tempMax: temp.average_max,
        description: `Historical monthly average ${Math.round(temp.average_min)}\u00b0C to ${Math.round(temp.average_max)}\u00b0C`,
      };
    }).filter(Boolean);
    return success(location, forecast);
  } catch (error) {
    return { ...agentFailure("WeatherAgent", error), metadata };
  }
}

// Standalone weather endpoint keeps its existing envelope and field names.
export default async function weatherAgent(destination, startDate, endDate, signal) {
  const { metadata, ...result } = await collectWeather(destination, startDate, endDate, signal);
  if (result.data) {
    result.data.forecast = result.data.forecast.map(({ forecastForAt, climateMonth, ...day }) => day);
  }
  return result;
}
