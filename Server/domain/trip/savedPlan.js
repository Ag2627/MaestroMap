import Joi from "joi";
import { inclusiveTripDays, text } from "./primitives.js";
import { tripRequestSchema } from "./request.js";
import { resolvedLocationSchema, resultSchemas } from "./results.js";
import { priceTimestamp } from "./budgetContracts.js";

export const savedPlanVersion = 2;
export const savedPlanBodyLimit = 256 * 1024;
const uuid = Joi.string().guid({ version: ["uuidv4"] }).lowercase();
const notes = Joi.array().items(text(400)).max(24).required();

const requestSchema = tripRequestSchema.fork(["budgetOptions", "itineraryOptions"], (schema) => schema.forbidden());
const resultsSchema = Joi.object(Object.fromEntries(Object.entries(resultSchemas).map(([agent, schema]) =>
  [agent, schema.optional()]))).min(1).required();

const snapshotSchema = Joi.object({
  schemaVersion: Joi.valid(savedPlanVersion).required(),
  runId: uuid,
  plannedAt: priceTimestamp,
  request: requestSchema.required(),
  locations: Joi.object({ origin: resolvedLocationSchema.allow(null), destination: resolvedLocationSchema.allow(null) }).required(),
  results: resultsSchema,
  assumptions: notes, warnings: notes, limitations: notes,
}).custom((value, helpers) => {
  const { request, results } = value;
  const { startDate, endDate, currency, timeZone, travellerCount } = request;
  const itinerary = results.itinerary?.data;
  const budget = results.budget?.data?.details;
  const inconsistentWeather = results.weather?.data?.days.some(({ date }) => date < startDate || date > endDate);
  const inconsistentBudget = budget && (budget.currency !== currency || budget.travellerCount !== (travellerCount ?? null));
  if (inconsistentWeather || inconsistentBudget) return helpers.error("any.invalid");
  if (itinerary && (!itinerary.details
    || itinerary.days.length !== inclusiveTripDays(startDate, endDate)
    || itinerary.days[0]?.date !== startDate || itinerary.days.at(-1)?.date !== endDate
    || itinerary.details.budget.currency !== currency
    || itinerary.details.timeZone !== (timeZone ?? null)
    || itinerary.days.some(({ activities }) => activities.length > 4))) return helpers.error("any.invalid");

  const alternatives = results.maps?.data?.alternatives ?? [];
  if (alternatives.length > 12 || alternatives.some((route) => route.geometry || route.segments?.some((leg) => leg.geometry))
    || (results.events?.data?.events.length ?? 0) > 50 || results.events?.data?.events.some(({ url }) => url)) {
    return helpers.error("any.invalid");
  }
  return value;
}).required();

export const savedPlanInput = Joi.object({ idempotencyKey: uuid.required(), snapshot: snapshotSchema }).strict();

function withoutGeometry({ geometry, segments, ...route }) {
  return { ...route, ...(segments && { segments: segments.map(({ geometry, ...leg }) => leg) }) };
}

export function createSavedPlanSnapshot(context) {
  const { budgetOptions, itineraryOptions, ...request } = context.request;
  const results = Object.fromEntries(Object.entries(context.results).filter(([, result]) => result)
    .map(([agent, result]) => {
      if (agent === "maps" && result.data) return [agent, {
        ...result, data: { alternatives: result.data.alternatives.slice(0, 12).map(withoutGeometry) },
      }];
      if (agent === "events" && result.data) return [agent, {
        ...result, data: { events: result.data.events.map(({ url, ...event }) => event) },
      }];
      return [agent, result];
    }));
  return Joi.attempt({
    schemaVersion: savedPlanVersion, runId: context.runId, plannedAt: context.completedAt,
    request, locations: context.locations, results,
    assumptions: context.assumptions, warnings: context.warnings, limitations: context.limitations,
  }, snapshotSchema, { convert: false });
}
