import Joi from "joi";
import { budgetOptionsSchema } from "./budgetContracts.js";
import { createItineraryInputSchema, itineraryOptionsSchema } from "./itineraryContracts.js";
import { amountMinor, bounded, currency, date, dateRange, location, mapsModes, text, transportMode } from "./primitives.js";

const MAX_TRIP_DAYS = 31;
const DEFAULT_CURRENCY = "INR";
const DEFAULT_MODE = "DRIVE";

export const tripTimeZone = Joi.string().max(100).pattern(/^[A-Za-z][A-Za-z0-9_+/-]*$/).custom((value, helpers) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    return helpers.error("any.invalid");
  }
}).messages({ "any.invalid": "{{#label}} must be a valid IANA time zone" });

const interests = Joi.array().items(text(80)).min(1).max(10).unique();
export const itineraryToolInputSchema = createItineraryInputSchema(tripTimeZone, interests);

const options = {
  travellerCount: bounded(50).strict(),
  transportModes: Joi.array().items(transportMode).min(1).max(6).unique(),
  currency,
  totalBudget: Joi.object({ amountMinor: amountMinor.required() }),
  budgetOptions: budgetOptionsSchema,
  itineraryOptions: itineraryOptionsSchema,
  preferences: Joi.object({
    interests,
    accommodationStyle: text(80),
    notes: text(400),
  }).min(1),
  timeZone: tripTimeZone,
};

const fields = {
  ...options,
  origin: location,
  destination: location.required(),
  startDate: date.required(),
  endDate: date.required(),
};

export const tripRequestSchema = Joi.object({ ...fields, currency: currency.required(), transportModes: options.transportModes.required() })
  .custom(dateRange("startDate", "endDate", MAX_TRIP_DAYS)).required();

const locationInput = Joi.alternatives().try(text(), location);

export const datedDestinationSchema = Joi.object({
  destination: locationInput.required(),
  startDate: date.required(), endDate: date.required(), timeZone: tripTimeZone,
}).custom(dateRange("startDate", "endDate", MAX_TRIP_DAYS)).required();

export const routeLookupSchema = Joi.object({
  origin: locationInput.required(), destination: locationInput.required(),
  transportMode: Joi.string().valid(...mapsModes).default(DEFAULT_MODE),
}).required();

export const tripPlanInputSchema = Joi.object({
  ...fields,
  origin: locationInput,
  destination: locationInput.required(),
  startDate: date,
  endDate: date,
  date,
}).custom(dateRange("startDate", "endDate", MAX_TRIP_DAYS, "date")).required();

// Input can already have passed the HTTP schema. Reusable callers can pass a validated canonical request.
export function normalizeTripRequest(input) {
  const { date: legacyDate, origin, destination, ...options } = input;
  const toLocation = (value) => typeof value === "string" ? { name: value } : value;
  const request = Joi.attempt({
    ...options,
    ...(origin !== undefined && { origin: toLocation(origin) }),
    destination: toLocation(destination),
    startDate: input.startDate ?? legacyDate,
    endDate: input.endDate ?? legacyDate,
    transportModes: input.transportModes ?? [DEFAULT_MODE],
    currency: input.currency ?? DEFAULT_CURRENCY,
  }, tripRequestSchema, { convert: false });
  const inputSources = Object.fromEntries(Object.keys(request).map((field) => [field, "provided"]));
  for (const field of ["startDate", "endDate"]) {
    if (input[field] === undefined) inputSources[field] = "legacy_alias";
  }
  for (const field of ["currency", "transportModes"]) {
    if (input[field] === undefined) inputSources[field] = "default";
  }
  return { request, inputSources };
}
