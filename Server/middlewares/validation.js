import Joi from "joi";
import { ApiError } from "../utils/apiError.js";

const text = (max = 160) => Joi.string().trim().min(1).max(max);
const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    ? value : helpers.error("any.invalid");
}).messages({ "any.invalid": "{{#label}} must be a real calendar date (YYYY-MM-DD)", "string.pattern.base": "{{#label}} must use YYYY-MM-DD" });
const DAY_MS = 86400000;
function dateRange(start, end, maxDays, fallback) {
  return (value, helpers) => {
    const from = value[start] || (fallback && value[fallback]);
    const to = value[end] || (fallback && value[fallback]);
    if (fallback && (!from || !to)) return helpers.message({ custom: "Start and end dates are required." });
    if (from && to) {
      const days = (Date.parse(to) - Date.parse(from)) / DAY_MS;
      if (days < 0) return helpers.message({ custom: "End date must be on or after start date." });
      if (days + 1 > maxDays) return helpers.message({ custom: `Date range cannot exceed ${maxDays} days.` });
    }
    return value;
  };
}
const lat = Joi.number().min(-90).max(90).required();
const longitude = Joi.number().min(-180).max(180).required();
const coordinates = Joi.object({ lat, lon: longitude, name: text() }).required();
const namedCoordinates = coordinates.keys({ name: text().required() });
const bounded = (max) => Joi.number().integer().min(1).max(max);
const typeList = Joi.string().pattern(/^[a-z_]{1,40}(?:,[a-z_]{1,40}){0,9}$/);
const typeName = Joi.string().pattern(/^[a-z_]{1,40}$/);
const radius = bounded(50000);
const placesOptions = {
  destination: coordinates, radius, limit: bounded(100), sort: Joi.string().valid("combined", "rating", "popularity"),
};
const email = Joi.string().trim().lowercase().email().max(254).required();
const id = Joi.string().hex().length(24).required();
const airport = Joi.string().uppercase().pattern(/^[A-Z]{3}$/).required();
export const requestSchemas = {
  signup: Joi.object({ fullname: text(100).required(), email, password: Joi.string().min(6).max(72, "utf8").required() }),
  signin: Joi.object({ email, password: Joi.string().max(512, "utf8").required() }),
  verification: Joi.object({ token: Joi.string().hex().length(64).required() }),
  plan: Joi.object({ origin: text(), destination: text().required(), startDate: date, endDate: date, date })
    .custom(dateRange("startDate", "endDate", 31, "date")),
  datedDestination: Joi.object({ destination: text().required(), startDate: date.required(), endDate: date.required() })
    .custom(dateRange("startDate", "endDate", 31)),
  routes: Joi.object({
    origin: text().required(), destination: text().required(),
    travelMode: Joi.string().valid("DRIVE", "BICYCLE", "WALK", "TWO_WHEELER", "TRANSIT").required(),
  }),
  nearby: Joi.object({
    ...placesOptions, types: Joi.alternatives().try(typeList, Joi.array().items(typeName).min(1).max(10)),
  }),
  topPlaces: Joi.object({ ...placesOptions, provider: Joi.string().valid("google", "opentripmap"), types: typeList }),
  openPlaces: Joi.object({ destination: coordinates, radius, kinds: typeList, limit: bounded(100) }),
  city: Joi.object({ city: text().required() }),
  hotel: Joi.object({
    cityCode: airport, checkInDate: date.required(), checkOutDate: date.required(), adults: bounded(9),
    currency: Joi.string().uppercase().pattern(/^[A-Z]{3}$/),
  }).custom(dateRange("checkInDate", "checkOutDate", 31)),
  flight: Joi.object({ source: airport, destination: airport }),
  compare: Joi.object({
    destination1: namedCoordinates, destination2: namedCoordinates,
    travelType: Joi.string().valid("single", "solo", "couple", "family", "friends", "adventure", "business").required(),
  }),
  generate: Joi.object({
    destination: Joi.object({ name: text().required(), lat, lng: longitude }).required(),
    days: bounded(7).required(),
    importType: Joi.string().valid("cheap", "intermediate", "luxury").default("intermediate"),
  }),
  savedTrip: Joi.object({
    destinationName: text().required(),
    itineraryData: Joi.array().items(Joi.object().unknown(true)).min(1).max(7).required(),
  }),
  tripId: Joi.object({ id }),
  listTrips: Joi.object({ limit: bounded(100).default(100), offset: Joi.number().integer().min(0).max(10000).default(0) }),
  events: Joi.object({ city: text(100), startDate: date, endDate: date, limit: bounded(100) })
    .custom(dateRange("startDate", "endDate", 31)),
  photo: Joi.object({
    ref: Joi.string().pattern(/^[A-Za-z0-9_-]{1,2048}$/).required(),
    exp: Joi.number().integer().min(1).required(),
    sig: Joi.string().hex().length(64).required(),
  }),
};

export function validate(schema, source = "body") {
  return (req, res, next) => {
    const { value, error } = schema.required().validate(req[source], {
      messages: { "string.pattern.base": "{{#label}} has an invalid format." },
    });
    if (error) {
      const details = error.details[0];
      const message = details.type === "object.unknown" ? "Request contains unsupported fields." : details.message;
      return next(new ApiError(400, "validation_error", message));
    }
    if (source === "body") req.body = value;
    else {
      req.validated ??= {};
      req.validated[source] = value;
    }
    next();
  };
}
