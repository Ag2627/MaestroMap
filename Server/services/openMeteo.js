import { calendar, shiftDate } from "../domain/trip/calendar.js";
import { date as dateSchema } from "../domain/trip/primitives.js";
import { upstreamFailure } from "../utils/providerHttp.js";

export const openMeteoAttribution = "Weather data by Open-Meteo (CC BY 4.0). Location data from GeoNames where used.";
const forecastDays = 16;
const descriptions = new Map([
  [0, "Clear"], [1, "Mainly clear"], [2, "Partly cloudy"], [3, "Overcast"],
  [45, "Fog"], [48, "Freezing fog"], [51, "Light drizzle"], [53, "Drizzle"], [55, "Heavy drizzle"],
  [56, "Freezing drizzle"], [57, "Freezing drizzle"], [61, "Light rain"], [63, "Rain"], [65, "Heavy rain"],
  [66, "Freezing rain"], [67, "Freezing rain"], [71, "Light snow"], [73, "Snow"], [75, "Heavy snow"],
  [77, "Snow grains"], [80, "Light rain showers"], [81, "Rain showers"], [82, "Heavy rain showers"],
  [85, "Snow showers"], [86, "Heavy snow showers"], [95, "Thunderstorm"], [96, "Thunderstorm with hail"], [99, "Thunderstorm with hail"],
]);

function validZone(zone) {
  if (typeof zone !== "string" || !zone) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; }
  catch { return false; }
}

export async function openMeteoWeather({ point, startDate, endDate, timeZone, now, http, signal, metadata }) {
  const today = calendar(timeZone).dateAt(now());
  const earliest = timeZone ? today : shiftDate(today, -1);
  const latest = shiftDate(today, timeZone ? forecastDays - 1 : forecastDays);
  metadata.kind = "forecast";
  metadata.warnings = [...(metadata.warnings ?? []), openMeteoAttribution];
  const noHorizon = { code: "outside_forecast_horizon", message: "These dates are outside the available 16-day forecast horizon." };
  if (endDate < earliest || startDate > latest) {
    metadata.emptyReason = noHorizon;
    return [];
  }

  const { data } = await http.get("https://api.open-meteo.com/v1/forecast", {
    params: {
      latitude: point.latitude, longitude: point.longitude, timezone: timeZone ?? "auto", forecast_days: forecastDays,
      daily: "temperature_2m_min,temperature_2m_max,weather_code",
    }, signal,
  });
  if (!data || data.error || !validZone(data.timezone)) throw upstreamFailure();
  const { time, temperature_2m_min: min, temperature_2m_max: max, weather_code: codes } = data.daily ?? {};
  if (!Array.isArray(time) || time.length > forecastDays ||
      ![min, max, codes].every((column) => Array.isArray(column) && column.length === time.length)) throw upstreamFailure();

  const clock = calendar(timeZone ?? data.timezone);
  metadata.dayBoundary = clock.basis;
  metadata.invalidDates = 0;
  const days = [];
  for (const [index, date] of time.entries()) {
    if (dateSchema.validate(date, { convert: false }).error || typeof date !== "string") {
      metadata.invalidDates++;
      continue;
    }
    if (date < startDate || date > endDate) continue;
    if (min[index] === null || max[index] === null || codes[index] === null) continue;
    if (!Number.isFinite(min[index]) || !Number.isFinite(max[index]) || min[index] > max[index] || !descriptions.has(codes[index])) {
      metadata.invalidDates++;
      continue;
    }
    // The provider's local date describes a daily interval. This is its start,
    // not a model issuance timestamp or an invented observation time.
    days.push({ date, forecastForAt: new Date(clock.startOfDay(date)).toISOString(),
      tempMin: min[index], tempMax: max[index], description: descriptions.get(codes[index]) });
  }
  if (!days.length && metadata.invalidDates) throw upstreamFailure();
  if (time.length && (startDate < time[0] || endDate > time.at(-1))) {
    metadata.warnings.push("Some dates fall outside the Open-Meteo forecast window.");
    if (!days.length && (endDate < time[0] || startDate > time.at(-1))) metadata.emptyReason = noHorizon;
  }
  return days;
}

const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const plain = (value) => typeof value === "string" ? value.normalize("NFKC").trim().toLowerCase() : "";

export async function openMeteoLocations(query, http, signal) {
  const [city, ...qualifiers] = query.split(",").map((part) => part.trim()).filter(Boolean);
  if (!city || city.length < 2) return [];
  const country = qualifiers.find((part) => /^[A-Za-z]{2}$/.test(part))?.toUpperCase();
  const { data } = await http.get("https://geocoding-api.open-meteo.com/v1/search", {
    params: { name: city, count: 10, language: "en", ...(country && { countryCode: country }) }, signal,
  });
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error || !Array.isArray(data.results ?? [])) throw upstreamFailure();
  return (data.results ?? []).filter((row) => {
    const region = /^[A-Z]{2}$/.test(row?.country_code ?? "") ? names.of(row.country_code) : undefined;
    const labels = [row?.country, row?.country_code, region, row?.admin1, row?.admin2, row?.admin3, row?.admin4].map(plain);
    return qualifiers.every((part) => labels.includes(plain(part)));
  }).map(({ name, latitude: lat, longitude: lon, country_code }) => ({ name, lat, lon, country: country_code }));
}
