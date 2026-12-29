import Joi from "joi";
import { amountMinor, bounded, currency, date, dateRange, text, transportMode } from "./primitives.js";

export const priceTimestamp = Joi.string().isoDate().pattern(/^\d{4}-\d{2}-\d{2}T.*Z$/);
export const priceSource = Joi.object({
  provider: text(80).required(), dataset: text(80).required(),
  collectedAt: priceTimestamp.required(), observedAt: priceTimestamp,
});
export const maxPriceOptions = 8;
export const maxDrivingRoutes = 4;
export const maxReportedCandidates = 8;
export const categories = Object.freeze(["intercity_transport", "accommodation", "local_transport", "food", "activities", "other"]);
const direction = Joi.string().valid("one_way", "return");
const identifier = text(40).pattern(/^[A-Za-z0-9_-]+$/);
const price = (scopes) => Joi.object({
  amountMinor: amountMinor.required(), currency: currency.required(), scope: Joi.string().valid(...scopes).required(),
});
const partyScopes = ["per_traveller", "party"];
const transportPrice = price([...partyScopes, "per_journey"]);
const lodgingPrice = price(["per_room_per_night", "per_room_per_stay", "per_night", "party"]);
const quoteFields = {
  source: priceSource.required(), validUntil: priceTimestamp,
  availability: Joi.string().valid("available", "unavailable").required(),
  environment: Joi.string().valid("live").required(),
};

const transport = Joi.object({
  id: identifier.required(), label: text(100).required(), mode: transportMode.required(),
  direction: direction.required(), departureDate: date.required(),
  returnDate: date.when("direction", { is: "return", then: Joi.required(), otherwise: Joi.forbidden() }),
  durationSeconds: Joi.number().integer().min(0).max(2_678_400).strict(),
  price: transportPrice.allow(null).required(),
}).custom(dateRange("departureDate", "returnDate", 31));

const accommodation = Joi.object({
  id: identifier.required(), label: text(100).required(), style: text(80),
  checkIn: date.required(), checkOut: date.required(),
  rooms: bounded(50).strict().required(), occupancyPerRoom: bounded(50).strict().required(),
  price: lodgingPrice.allow(null).required(),
  taxesIncluded: Joi.boolean().strict(), extraFeesMinor: amountMinor,
}).custom(dateRange("checkIn", "checkOut", 31)).custom((value, helpers) =>
  value.checkIn === value.checkOut || (value.taxesIncluded === true && value.extraFeesMinor !== undefined)
    ? helpers.error("any.invalid") : value);

export const trustedBudgetQuotesSchema = Joi.object({
  transport: Joi.array().items(transport.keys(quoteFields)).unique("id").max(maxPriceOptions),
  accommodation: Joi.array().items(accommodation.keys(quoteFields)).unique("id").max(maxPriceOptions),
  admissions: Joi.array().items(Joi.object({
    ...quoteFields, eventId: text(160).required(), date: date.required(), price: price(partyScopes).allow(null).required(),
  })).unique("eventId").max(maxPriceOptions),
}).required();

export const budgetOptionsSchema = Joi.object({
  journeyDirection: direction,
  driving: Joi.object({
    currency: currency.required(), fuelMinorPerLitre: amountMinor.required(),
    mileageMetresPerLitre: bounded(1_000_000).strict().required(), vehicles: bounded(50).strict().required(),
    additionalMinorPerVehicleJourney: amountMinor,
  }),
  transport: Joi.array().items(transport).unique("id").max(maxPriceOptions),
  accommodation: Joi.array().items(accommodation).unique("id").max(maxPriceOptions),
  lodgingNotNeeded: Joi.boolean().strict().valid(true),
  expenses: Joi.array().items(Joi.object({
    category: Joi.string().valid(...categories.slice(2)).required(),
    price: price(partyScopes).allow(null).required(),
  })).unique("category").max(4),
  eventIds: Joi.array().items(text(160)).unique().max(maxPriceOptions),
}).oxor("accommodation", "lodgingNotNeeded");

export const budgetToolInputSchema = Joi.object({
  startDate: date.required(), endDate: date.required(),
  travellerCount: bounded(50).strict(),
  currency: currency.required(),
  totalBudget: Joi.object({ amountMinor: amountMinor.required() }),
  transportModes: Joi.array().items(transportMode).min(1).max(6).unique().required(),
  accommodationStyle: text(80),
  budgetOptions: budgetOptionsSchema,
}).custom(dateRange("startDate", "endDate", 31)).required();

const category = Joi.string().valid(...categories);
const priceType = Joi.string().valid("provider_quote", "estimate", "user_provided", "unavailable");
const line = Joi.object({
  category: category.required(), label: text(160).required(), amountMinor: amountMinor.allow(null).required(),
  complete: Joi.boolean().required(), availability: Joi.string().valid("available", "partial", "unavailable").required(), priceType: priceType.required(), sources: Joi.array().items(priceSource).max(8).required(),
  evidence: Joi.array().items(Joi.object({
    amountMinor: amountMinor.required(),
    scope: Joi.string().valid("per_traveller", "party", "per_journey", "per_night", "per_room_per_night", "per_room_per_stay").required(),
    quantity: bounded(1550).strict().required(), source: priceSource.required(), validUntil: priceTimestamp, referenceId: text(160), referenceDate: date,
  })).max(8).required(),
});

const candidate = Joi.object({
  id: text(180).required(), transportId: text(100).allow(null).required(), accommodationId: text(100).allow(null).required(),
  transportMode: transportMode.allow(null).required(), durationSeconds: Joi.number().min(0).allow(null).required(),
  drivingEstimate: Joi.object({
    distanceMeters: amountMinor.required(), fuelMinorPerLitre: amountMinor.required(),
    mileageMetresPerLitre: bounded(1_000_000).required(), vehicles: bounded(50).required(), journeys: bounded(2).required(),
    fuelMinor: amountMinor.allow(null).required(), additionalMinorPerVehicleJourney: amountMinor.allow(null).required(),
    additionalMinor: amountMinor.allow(null).required(),
  }),
  direction: direction.allow(null).required(), nights: Joi.number().integer().min(0).max(30).required(),
  rooms: bounded(50).allow(null).required(),
  breakdown: Joi.array().items(line).unique("category").length(categories.length).required(),
  knownSubtotalMinor: amountMinor.allow(null).required(), totalMinor: amountMinor.allow(null).required(),
  pricingCoverage: Joi.string().valid("complete", "partial", "unavailable").required(),
  feasibility: Joi.string().valid("estimated_within_budget", "estimated_above_budget", "unknown", "budget_not_set").required(),
  remainingMinor: amountMinor.allow(null).required(), amountOverMinor: amountMinor.allow(null).required(),
  unavailableCategories: Joi.array().items(category).max(categories.length).required(),
  priceCertainty: Joi.string().valid("quotes", "estimated_or_user_provided", "mixed", "unavailable").required(),
}).custom((value, helpers) => {
  if (value.totalMinor === null) {
    const coverage = value.knownSubtotalMinor === null ? "unavailable" : "partial";
    return value.pricingCoverage === coverage && value.feasibility === "unknown"
      && value.remainingMinor === null && value.amountOverMinor === null ? value : helpers.error("any.invalid");
  }
  return value.pricingCoverage === "complete" && value.totalMinor === value.knownSubtotalMinor
    && value.breakdown.every(({ complete, amountMinor: amount }) => complete && amount !== null)
    && value.feasibility !== "unknown" ? value : helpers.error("any.invalid");
});

export const budgetResultDetails = Joi.object({
  currency: currency.required(), travellerCount: bounded(50).allow(null).required(), budgetMinor: amountMinor.allow(null).required(),
  candidates: Joi.array().items(candidate).unique("id").min(1).max(maxReportedCandidates).required(),
  evaluatedCount: Joi.number().integer().min(1).max((maxPriceOptions * 2 + maxDrivingRoutes) * maxPriceOptions * 2).required(),
  rejected: Joi.array().items(Joi.object({
    category: category.required(), id: text(100).required(), code: text(64).required(),
  })).max(48).required(),
  recommendationId: text(180).allow(null).required(),
  baselineId: text(180).allow(null).required(), savingsMinor: amountMinor.allow(null).required(),
  tradeOffs: Joi.array().items(text(240)).max(4).required(),
  coverage: Joi.string().valid("complete", "partial", "unavailable").required(),
});
