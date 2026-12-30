import { createHash } from "node:crypto";
import { readRatePolicies } from "../config/protection.js";
import RateBucket from "../models/RateBucket.js";
import { ApiError, sendError } from "../utils/apiError.js";

export async function consumeMongoBucket({ key, expiresAt, limit, weight = 1 }) {
  await RateBucket.init();
  const spent = { $ifNull: ["$count", 0] };
  const next = { $add: [spent, weight] };
  const update = [{ $set: { expiresAt, count: { $cond: [{ $lte: [next, limit] }, next, spent] } } }];
  const options = { upsert: true, returnDocument: "before", maxTimeMS: 2000 };
  const charged = (record) => (record?.count ?? 0) + weight;
  try {
    return charged(await RateBucket.collection.findOneAndUpdate({ _id: key }, update, options));
  } catch (error) {
    if (error.code !== 11000) throw error;
    return charged(await RateBucket.collection.findOneAndUpdate({ _id: key }, update, { ...options, upsert: false }));
  }
}

export function createRateLimiter(policies, { consume = consumeMongoBucket, now = Date.now } = {}) {
  return (scope, identify, weight = 1) => async (req, res, next) => {
    policies ??= readRatePolicies();
    const { limit, windowMs } = policies[scope];
    const time = now();
    const reset = (Math.floor(time / windowMs) + 1) * windowMs;
    const identity = identify ? identify(req) : req.ip?.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
    const key = createHash("sha256").update(JSON.stringify([scope, identity, reset])).digest("hex");
    let count;
    try {
      count = weight > limit ? limit + 1 : await consume({ key, expiresAt: new Date(reset), limit, weight });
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
