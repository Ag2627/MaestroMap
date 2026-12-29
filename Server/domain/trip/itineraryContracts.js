import Joi from "joi";
import { amountMinor, bounded, currency, date, dateRange, location, text } from "./primitives.js";
import { priceSource, priceTimestamp } from "./budgetContracts.js";

const localTime = Joi.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const kind = Joi.string().valid("attraction", "meal", "accommodation");
const setting = Joi.string().valid("indoor", "outdoor", "unknown");
const reference = text(220);
const price = Joi.object({
  amountMinor: amountMinor.required(), currency: currency.required(),
  scope: Joi.string().valid("per_traveller", "party").required(),
});
export const candidateInput = Joi.object({
  id: text(48).pattern(/^[A-Za-z0-9_-]+$/).required(), title: text(160).required(), kind: kind.required(),
  setting, location, tags: Joi.array().items(text(30)).max(4).unique(),
  durationMinutes: bounded(180).strict(), price,
  visitDate: date, window: Joi.object({ start: localTime.required(), end: localTime.required() })
    .custom((value, helpers) => value.start < value.end ? value : helpers.error("any.invalid")),
});
export const activityCandidate = candidateInput.keys({
  id: reference.required(), source: priceSource.required(), evidence: Joi.string().valid("caller", "provider").required(),
});
export const itineraryOptionsSchema = Joi.object({
  discoverPlaces: Joi.boolean().strict(), aiAssisted: Joi.boolean().strict(),
  maxActivitiesPerDay: bounded(4).strict(),
  candidates: Joi.array().items(candidateInput).max(16).unique("id"),
  journey: Joi.object({
    outboundDepartureAt: priceTimestamp, arrivalAt: priceTimestamp,
    returnDepartureAt: priceTimestamp,
  }).custom((value, helpers) => {
    const { outboundDepartureAt, arrivalAt, returnDepartureAt } = value;
    return (outboundDepartureAt && arrivalAt && Date.parse(outboundDepartureAt) > Date.parse(arrivalAt))
      || (returnDepartureAt && (arrivalAt || outboundDepartureAt)
        && Date.parse(returnDepartureAt) <= Date.parse(arrivalAt || outboundDepartureAt))
      ? helpers.error("any.invalid") : value;
  }),
}).custom((value, helpers) => Buffer.byteLength(JSON.stringify(value)) <= 10 * 1024
  ? value : helpers.error("any.invalid"));

export function createItineraryInputSchema(timeZone, interests) {
  return Joi.object({
    destination: location.required(), startDate: date.required(), endDate: date.required(), timeZone,
    currency: currency.required(), travellerCount: bounded(50).strict(), interests,
    totalBudget: Joi.object({ amountMinor: amountMinor.required() }),
    returnJourney: Joi.boolean().strict(),
    itineraryOptions: itineraryOptionsSchema.required(),
  }).custom(dateRange("startDate", "endDate", 31)).required();
}

export const itineraryActivityFields = {
  referenceId: reference, kind: kind.valid("event"), setting, source: priceSource,
  schedule: Joi.object({
    start: localTime.required(), end: localTime.allow(null, "24:00").required(),
    basis: Joi.string().valid("suggested", "event_listing").required(),
  }).custom((value, helpers) => !value.end || value.start < value.end ? value : helpers.error("any.invalid")),
  durationMinutes: bounded(1440),
  priceEvidence: Joi.object({
    priceType: Joi.string().valid("user_provided", "provider_quote", "unavailable").required(),
    partyAmountMinor: amountMinor.allow(null).required(), currency: currency.required(), countedInBudget: Joi.boolean().required(),
    source: priceSource, validUntil: priceTimestamp,
  }),
  openingHours: Joi.string().valid("unknown", "caller_window", "event_listing"),
};
export const itineraryDayFields = {
  weatherSource: priceSource,
  dayNumber: bounded(31),
  weather: Joi.string().valid("rain_forecast", "other_forecast", "climate_estimate", "unavailable"),
  travel: Joi.string().valid("arrival_day", "return_day", "arrival_and_return", "none"),
};
export const itineraryDetailsSchema = Joi.object({
  scheduleType: Joi.string().valid("suggested").required(),
  assistance: Joi.string().valid("deterministic", "ai_assisted", "deterministic_fallback").required(),
  destination: location.required(), timeZone: text(100).allow(null).required(),
  transport: Joi.object({
    source: priceSource, routeId: reference.allow(null).required(), mode: text(24).allow(null).required(),
    durationSeconds: Joi.number().min(0).max(Number.MAX_SAFE_INTEGER).allow(null).required(),
    arrivalAt: priceTimestamp.allow(null).required(), returnDepartureAt: priceTimestamp.allow(null).required(),
    arrivalEvidence: Joi.string().valid("unknown", "caller", "estimated_from_route").required(),
  }).required(),
  accommodation: Joi.object({
    referenceId: reference, title: text(240).required(), basis: Joi.string().valid("budget_evidence", "candidate").required(),
    nights: Joi.number().integer().min(0).max(30), rooms: bounded(50).allow(null), source: priceSource,
  }).allow(null).required(),
  budget: Joi.object({
    candidateId: reference.allow(null).required(), currency: currency.required(),
    knownBaseMinor: amountMinor.allow(null).required(), additionalKnownMinor: amountMinor.required(),
    limitMinor: amountMinor.allow(null).required(),
    feasibility: Joi.string().valid("estimated_within_budget", "estimated_above_budget", "unknown", "budget_not_set").required(),
    coverage: Joi.string().valid("complete", "partial", "unavailable").required(),
  }).required(),
  influencedBy: Joi.array().items(Joi.string().valid("weather", "maps", "events", "budget", "preferences")).unique().max(5).required(),
  unscheduled: Joi.array().items(Joi.object({ referenceId: reference.required(), reason: text(80).required() })).max(60).required(),
  decisions: Joi.array().items(text(240)).max(8).required(),
});

export function validateDatedSchedule(data, helpers) {
  if (!data.details) return data;
  const unique = new Set();
  const first = Date.parse(data.days[0]?.date);
  const valid = Number.isFinite(first) && data.days.every((day, index) => {
    if (day.dayNumber !== index + 1 || Date.parse(day.date) !== first + index * 86400000) return false;
    let end = "00:00";
    return day.activities.every(({ referenceId, schedule }) => {
      if (!referenceId || !schedule || unique.has(referenceId) || schedule.start < end) return false;
      unique.add(referenceId);
      end = schedule.end ?? "24:00";
      return true;
    });
  });
  return valid ? data : helpers.error("any.invalid");
}

export const rankingResponseSchema = Joi.object({
  ranking: Joi.array().items(Joi.object({ id: text(12).required(), date: date.required() })).max(20).unique("id").required(),
}).required();
