import Joi from "joi";
import { budgetResultDetails, priceSource as source, priceTimestamp as timestamp } from "./budgetContracts.js";
import { itineraryActivityFields, itineraryDayFields, itineraryDetailsSchema, validateDatedSchedule } from "./itineraryContracts.js";
import { amountMinor, coordinates, currency, date, location, text, transportMode } from "./primitives.js";

export const agentNames = Object.freeze(["weather", "maps", "events", "budget", "itinerary"]);

const notes = Joi.array().items(text(400));

export const resolvedLocationSchema = location.keys({ coordinates: coordinates.required(), countryCode: Joi.string().length(2), source: source.required() });

export const moneySchema = Joi.object({
  amountMinor: amountMinor.required(),
  currency: currency.required(),
  priceType: Joi.string().valid("estimate", "quote").required(),
  scope: Joi.string().valid("per_traveller", "party").required(),
});

const routeMetrics = {
  id: text(80).required(),
  description: text(400),
  transportMode: transportMode.required(),
  distanceMeters: Joi.number().integer().min(0).allow(null).required(),
  durationSeconds: Joi.number().min(0).max(Number.MAX_SAFE_INTEGER).allow(null).required(),
  geometry: Joi.object({
    encoding: Joi.string().valid("google_encoded_polyline").required(),
    value: Joi.string().pattern(/^[\x3f-\x7e]+$/).max(250000).required(),
  }),
  source: source.required(),
  availability: Joi.string().valid("available", "partial", "unavailable").required(),
};
const validateRouteMetrics = (route, helpers) => {
  const missing = Number(route.distanceMeters === null) + Number(route.durationSeconds === null);
  return route.availability === ["available", "partial", "unavailable"][missing] ? route : helpers.error("any.invalid");
};
const segment = Joi.object(routeMetrics).custom(validateRouteMetrics);
export const routeSchema = Joi.object({
  ...routeMetrics,
  segments: Joi.array().items(segment).min(1),
  price: moneySchema.allow(null),
}).custom(validateRouteMetrics);

export const weatherDaySchema = Joi.object({
  date: date.required(),
  kind: Joi.string().valid("forecast", "climate_estimate").required(),
  temperatureMinC: Joi.number().required(),
  temperatureMaxC: Joi.number().min(Joi.ref("temperatureMinC")).required(),
  description: text(400).required(),
  forecastForAt: Joi.when("kind", { is: "forecast", then: timestamp.required(), otherwise: Joi.forbidden() }),
  climateMonth: Joi.when("kind", {
    is: "climate_estimate", then: Joi.number().integer().min(1).max(12).required(), otherwise: Joi.forbidden(),
  }),
});

export const eventSchema = Joi.object({
  id: text(160),
  description: text(600),
  name: text(400).required(),
  date: date.required(),
  localTime: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/),
  timeLabel: text(200),
  startsAt: timestamp,
  endsAt: timestamp,
  venue: Joi.object({ name: text(240), city: text(), country: text(), coordinates }),
  url: Joi.string().uri({ scheme: ["https", "http"] }).max(2048),
  source: source.required(),
  attribution: text(160),
});

const budgetItem = Joi.object({ label: text(240).required(), price: moneySchema.allow(null).required() });
const itineraryActivity = Joi.object({
  ...itineraryActivityFields,
  title: text(240).required(), description: text(600), location, startsAt: timestamp, endsAt: timestamp,
  price: moneySchema.allow(null),
});

const shapes = {
  weather: {
    schema: Joi.object({
      days: Joi.array().items(weatherDaySchema).unique("date").required(),
      missingDates: Joi.array().items(date).unique(),
      dayBoundary: Joi.string().valid("time_zone", "provider_offset", "utc"),
    }), collection: "days",
  },
  maps: { schema: Joi.object({ alternatives: Joi.array().items(routeSchema).unique("id").required() }), collection: "alternatives" },
  events: { schema: Joi.object({ events: Joi.array().items(eventSchema).required() }), collection: "events" },
  budget: { schema: Joi.object({ items: Joi.array().items(budgetItem).required(), total: moneySchema.allow(null).required(), details: budgetResultDetails }), collection: "items" },
  itinerary: {
    schema: Joi.object({
      days: Joi.array().items(Joi.object({
        ...itineraryDayFields, date: date.required(), activities: Joi.array().items(itineraryActivity).required(),
      })).unique("date").required(),
      details: itineraryDetailsSchema,
    }).custom(validateDatedSchedule), collection: "days",
  },
};

export const resultSchemas = Object.fromEntries(Object.entries(shapes).map(([agent, { schema, collection }]) => [
  agent,
  Joi.object({
    agent: Joi.valid(agent).required(),
    status: Joi.string().valid("success", "partial", "empty", "failure", "skipped").required(),
    collectedAt: timestamp.required(),
    sources: Joi.when("status", {
      is: Joi.valid("failure", "skipped"), then: Joi.array().items(source).required(),
      otherwise: Joi.array().items(source).min(1).required(),
    }),
    reason: Joi.when("status", {
      is: "success", then: Joi.forbidden(),
      otherwise: Joi.object({ code: text(80).required(), message: text(400).required() }).required(),
    }),
    data: Joi.when("status", {
      is: Joi.valid("failure", "skipped"), then: Joi.forbidden(), otherwise: schema.required(),
    }),
    ...(["weather", "events"].includes(agent) && { resolvedDestination: resolvedLocationSchema }),
    assumptions: notes,
    limitations: notes,
    warnings: notes,
  }).custom((result, helpers) => {
    if (!result.data) return result;
    const hasData = result.data[collection].length > 0 || (agent === "budget" && result.data.total !== null);
    return hasData === (result.status !== "empty") ? result : helpers.error("any.invalid");
  }).required(),
]));

export function validateAgentResult(result) {
  const schema = Object.hasOwn(resultSchemas, result?.agent) && resultSchemas[result.agent];
  if (!schema) throw new TypeError("Unknown trip agent.");
  return Joi.attempt(result, schema, { convert: false });
}

export function collectedSource(provider, dataset, collectedAt = new Date().toISOString()) {
  return { provider, dataset, collectedAt };
}
