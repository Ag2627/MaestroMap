import Joi from "joi";

export const DAY_MS = 86400000;
export const text = (max = 160) => Joi.string().trim().min(1).max(max);
export const bounded = (max) => Joi.number().integer().min(1).max(max);
export const latitude = Joi.number().min(-90).max(90).required();
export const longitude = Joi.number().min(-180).max(180).required();

export const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
    ? value : helpers.error("any.invalid");
}).messages({
  "any.invalid": "{{#label}} must be a real calendar date (YYYY-MM-DD)",
  "string.pattern.base": "{{#label}} must use YYYY-MM-DD",
});

export function inclusiveTripDays(start, end) {
  return (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
}

export function dateRange(start, end, maxDays, fallback) {
  return (value, helpers) => {
    const from = value[start] || (fallback && value[fallback]);
    const to = value[end] || (fallback && value[fallback]);
    if (fallback && (!from || !to)) return helpers.message({ custom: "Start and end dates are required." });
    if (from && to) {
      const days = inclusiveTripDays(from, to);
      if (days < 1) return helpers.message({ custom: "End date must be on or after start date." });
      if (days > maxDays) return helpers.message({ custom: `Date range cannot exceed ${maxDays} days.` });
    }
    return value;
  };
}

export const mapsModes = Object.freeze(["DRIVE", "BICYCLE", "WALK", "TWO_WHEELER", "TRANSIT"]);
export const transportMode = Joi.string().valid(...mapsModes, "FLIGHT");
export const currency = Joi.string().uppercase().valid(...Intl.supportedValuesOf("currency"));
export const amountMinor = Joi.number().integer().min(0).max(Number.MAX_SAFE_INTEGER).strict();
export const coordinates = Joi.object({ latitude: latitude.strict(), longitude: longitude.strict() });
export const location = Joi.object({ name: text().required(), coordinates });
