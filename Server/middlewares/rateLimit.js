import { createHash } from "node:crypto";
import { readRatePolicies } from "../config/protection.js";
import RateBucket from "../models/RateBucket.js";
import { ApiError, sendError } from "../utils/apiError.js";

export async function consumeMongoBucket({ key, expiresAt, limit }) {
  await RateBucket.init();
  const update = [{ $set: {
    expiresAt,
    count: { $min: [limit + 1, { $add: [{ $ifNull: ["$count", 0] }, 1] }] },
  } }];
  const options = { upsert: true, returnDocument: "after", maxTimeMS: 2000 };
  try {
    return (await RateBucket.collection.findOneAndUpdate({ _id: key }, update, options)).count;
  } catch (error) {
    if (error.code !== 11000) throw error;
    return (await RateBucket.collection.findOneAndUpdate({ _id: key }, update, { ...options, upsert: false })).count;
  }
}

export function createRateLimiter(policies, { consume = consumeMongoBucket, now = Date.now } = {}) {
  return (scope, identify) => async (req, res, next) => {
    policies ??= readRatePolicies();
    const { limit, windowMs } = policies[scope];
    const time = now();
    const reset = (Math.floor(time / windowMs) + 1) * windowMs;
    const identity = identify ? identify(req) : req.ip?.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
    const key = createHash("sha256").update(JSON.stringify([scope, identity, reset])).digest("hex");
    let count;
    try {
      count = await consume({ key, expiresAt: new Date(reset), limit });
    } catch {
      return next(new ApiError(503, "rate_limit_unavailable", "Request protection is temporarily unavailable."));
    }
    if (count > limit) {
      const retryAfter = Math.max(1, Math.ceil((reset - time) / 1000));
      res.set("Retry-After", String(retryAfter));
      return sendError(res, 429, "rate_limit_exceeded", "Too many requests. Please try again later.", { retryAfter });
    }
    next();
  };
}
