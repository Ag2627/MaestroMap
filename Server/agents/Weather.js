import { readProviders } from "../config/providers.js";
import { openMeteoWeather } from "../services/openMeteo.js";
import { ApiError } from "../utils/apiError.js";
import { calendar, shiftDate } from "../domain/trip/calendar.js";
import { inclusiveTripDays } from "../domain/trip/primitives.js";
import { normalizeWeather } from "../domain/trip/providerResults.js";
import { collectedSource } from "../domain/trip/results.js";
import { toLegacyWeather } from "../domain/trip/legacyPlan.js";
import { agentFailure, providerDeadline, providerHttp, upstreamFailure } from "../utils/providerHttp.js";
import { geocodingSignal, openWeatherKey, resolveLocation } from "../services/location.js";

function productError(status) {
  if (status === 401 || status === 403) {
    return new ApiError(502, "weather_access_denied", "OpenWeather denied access to this weather product.");
  }
  if (status === 404 || status === 410) {
    return new ApiError(502, "weather_product_unsupported", "This OpenWeather product is unavailable at its configured endpoint.");
  }
}

function monthlyDays(list, dates) {
  const byMonth = new Map();
  const duplicates = new Set();
  const positional = list.length === 12 && list.every((row) => row?.month === undefined);
  list.forEach((row, index) => {
    const month = positional ? index + 1 : Number(row?.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) return;
    if (byMonth.has(month)) duplicates.add(month);
    byMonth.set(month, row?.temp);
  });
  const usable = ([month, temp]) => !duplicates.has(month)
    && Number.isFinite(temp?.average_min) && Number.isFinite(temp?.average_max)
    && temp.average_min <= temp.average_max;
  const monthlyTemperatures = new Map([...byMonth].filter(usable));
  if (list.length && !monthlyTemperatures.size) {
    throw new ApiError(502, "weather_product_unsupported", "The legacy monthly weather endpoint did not return usable monthly averages.");
  }

  return dates.flatMap((date) => {
    const month = Number(date.slice(5, 7));
    const temp = monthlyTemperatures.get(month);
    if (!temp) return [];
    return [{
      date, climateMonth: month, tempMin: temp.average_min, tempMax: temp.average_max,
      description: `Historical monthly average ${Math.round(temp.average_min)}\u00b0C to ${Math.round(temp.average_max)}\u00b0C`,
    }];
  });
}

export async function getWeather({ destination, startDate, endDate, timeZone }, {
  signal = AbortSignal.timeout(providerDeadline()), resolution,
  resolve = resolveLocation, http = providerHttp, getKey = openWeatherKey, now = Date.now, provider = readProviders().weather,
} = {}) {
  const count = inclusiveTripDays(startDate, endDate);
  const dates = Array.from({ length: count }, (_, index) => shiftDate(startDate, index));
  const metadata = { sources: [], requestedDates: dates };
  let resolved;
  const success = (forecast) => normalizeWeather({ status: "success", data: { forecast }, metadata }, count, resolved);
  const fail = (error) => normalizeWeather({ ...agentFailure("WeatherAgent", error), metadata }, count, resolved);

  try {
    const appid = provider === "open_weather" ? getKey() : undefined;
    if (provider === "open_weather" && !appid) {
      return fail(new ApiError(503, "configuration_missing", "Missing configuration: OPENWEATHER_API_KEY."));
    }
    const lookup = await (resolution ?? resolve(destination, { signal: geocodingSignal(signal), http, getKey }));
    metadata.sources.push(...lookup.sources);
    metadata.warnings = lookup.warnings;
    if (lookup.status === "unavailable") {
      metadata.emptyReason = lookup.reason;
      return success([]);
    }
    if (lookup.status !== "resolved") return fail(new ApiError(502, lookup.reason.code, lookup.reason.message));

    resolved = lookup.location;
    if (provider === "open_meteo") {
      metadata.sources.push(collectedSource("Open-Meteo", "daily_forecast"));
      return success(await openMeteoWeather({ point: resolved.coordinates, startDate, endDate, timeZone, now, http, signal, metadata }));
    }
    const { latitude: lat, longitude: lon } = resolved.coordinates;
    const baseOptions = { params: { lat, lon, appid, units: "metric" }, signal, mapStatus: productError };
    const today = calendar(timeZone).dateAt(now());
    // Leave one adjacent day to the provider's destination offset when no IANA zone was supplied.
    const earliest = timeZone ? today : shiftDate(today, -1);
    const latest = shiftDate(today, timeZone ? 15 : 16);

    if (endDate >= earliest && startDate <= latest) {
      const { data } = await http.get("https://api.openweathermap.org/data/2.5/forecast/daily", {
        ...baseOptions, params: { ...baseOptions.params, cnt: 16 },
      });
      metadata.kind = "forecast";
      metadata.sources.push(collectedSource("OpenWeatherMap", "daily_forecast"));
      if (!Array.isArray(data?.list)) throw upstreamFailure();
      const datesAtDestination = calendar(timeZone, data.city?.timezone ?? data.timezone);
      metadata.dayBoundary = datesAtDestination.basis;
      const days = [];
      let invalidDates = 0;
      for (const day of data.list) {
        const target = new Date(day?.dt * 1000);
        if (!Number.isFinite(day?.dt) || !Number.isFinite(target.getTime())) {
          invalidDates++;
          continue;
        }
        const date = datesAtDestination.dateAt(target.getTime());
        if (date < startDate || date > endDate) continue;
        days.push({
          date, forecastForAt: target.toISOString(), tempMin: day.temp?.min, tempMax: day.temp?.max,
          description: day.weather?.[0]?.description,
        });
      }
      metadata.invalidDates = invalidDates;
      if (invalidDates > 0 && invalidDates === data.list.length) throw upstreamFailure();
      return success(days);
    }

    const { data } = await http.get("https://api.openweathermap.org/data/2.5/climate/month", baseOptions);
    metadata.kind = "climate_estimate";
    metadata.sources.push(collectedSource("OpenWeatherMap", "monthly_climate"));
    if (!Array.isArray(data?.list)) {
      throw new ApiError(502, "weather_product_unsupported", "The legacy monthly weather endpoint did not return monthly averages.");
    }
    return success(monthlyDays(data.list, dates));
  } catch (error) {
    return fail(error);
  }
}

export default async function weatherAgent(destination, startDate, endDate, signal, timeZone) {
  return toLegacyWeather(await getWeather({ destination, startDate, endDate, timeZone }, { signal }));
}
