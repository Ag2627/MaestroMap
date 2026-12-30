import Joi from "joi";
import { budgetOptionsSchema } from "./budgetContracts.js";
import { dateRange } from "./primitives.js";
import { tripRequestSchema } from "./request.js";

const canonical = (name) => tripRequestSchema.extract(name);
const sharedBudget = (name) => budgetOptionsSchema.extract(name);
const sideEvidence = Joi.object({
  transport: sharedBudget("transport"),
  accommodation: sharedBudget("accommodation"), lodgingNotNeeded: sharedBudget("lodgingNotNeeded"),
  expenses: sharedBudget("expenses"), eventIds: sharedBudget("eventIds"),
  additionalMinorPerVehicleJourney: sharedBudget("driving").extract("additionalMinorPerVehicleJourney"),
}).oxor("accommodation", "lodgingNotNeeded");

const destination = Joi.object({
  location: canonical("destination").required(),
  timeZone: canonical("timeZone"), priceEvidence: sideEvidence,
});

export function sameDestination(a, b) {
  if (a.coordinates && b.coordinates) {
    const longitude = (point) => point.longitude === -180 ? 180 : point.longitude;
    return a.coordinates.latitude === b.coordinates.latitude && longitude(a.coordinates) === longitude(b.coordinates);
  }
  const name = (place) => place.name.normalize("NFKC").toLowerCase().replace(/\s*,\s*/g, ",").replace(/\s+/g, " ").trim();
  return name(a) === name(b);
}

export const comparisonRequestSchema = Joi.object({
  origin: canonical("origin").required(), destinations: Joi.array().items(destination).length(2).required(),
  startDate: canonical("startDate").required(), endDate: canonical("endDate").required(),
  travellerCount: canonical("travellerCount").required(), currency: canonical("currency").required(),
  transportModes: canonical("transportModes").required(), totalBudget: canonical("totalBudget"),
  preferences: canonical("preferences"), journeyDirection: sharedBudget("journeyDirection"),
  driving: sharedBudget("driving"),
  priority: Joi.string().valid("balanced", "lower_cost", "weather", "events", "shorter_travel").default("balanced"),
  weatherPreference: Joi.string().valid("less_rain", "warmer", "cooler"),
}).custom(dateRange("startDate", "endDate", 31)).custom((value, helpers) => {
  const [left, right] = value.destinations;
  if (sameDestination(left.location, right.location)) return helpers.message({ custom: "Choose two distinct destinations." });
  if (!value.driving && value.destinations.some(({ priceEvidence }) => priceEvidence?.additionalMinorPerVehicleJourney !== undefined)) {
    return helpers.message({ custom: "Supply the shared driving assumptions before entering destination tolls." });
  }
  return value;
}).required();

export function comparisonTrip(request, side, origin) {
  const { startDate, endDate, travellerCount, currency, transportModes, totalBudget, preferences, journeyDirection, driving } = request;
  const { additionalMinorPerVehicleJourney, ...evidence } = side.priceEvidence ?? {};
  return {
    origin, destination: side.location, startDate, endDate, travellerCount, currency, transportModes,
    ...(totalBudget && { totalBudget }), ...(preferences && { preferences }), ...(side.timeZone && { timeZone: side.timeZone }),
    budgetOptions: {
      ...evidence, ...(journeyDirection && { journeyDirection }),
      ...(driving && { driving: { ...driving, ...(additionalMinorPerVehicleJourney !== undefined && { additionalMinorPerVehicleJourney }) } }),
    },
  };
}
