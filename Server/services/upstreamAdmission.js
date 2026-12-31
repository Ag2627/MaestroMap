import { randomUUID } from "node:crypto";
import RateBucket from "../models/RateBucket.js";
import { ApiError } from "../utils/apiError.js";

// The database clock sets both windows. A fixed document per scope also carries
// expiring leases, so concurrency is bounded across processes and day rollover.
export function createUpstreamAdmission({ collection = RateBucket.collection, ready = () => RateBucket.init() } = {}) {
  return async function acquire(scope, [minuteLimit, dayLimit, concurrency]) {
    const id = "upstream:" + scope;
    const lease = randomUUID();
    const minute = { $dateTrunc: { date: "$$NOW", unit: "minute" } };
    const second = { $dateTrunc: { date: "$NOW", unit: "second" } };
    const burst = { ticketmaster: 2, opentripmap: 5, opentripmap_detail: 5 }[scope] ?? Number.MAX_SAFE_INTEGER;
    const day = { $dateTrunc: { date: "$$NOW", unit: "day" } };
    const currentCount = (field, boundary, count) => ({
      $cond: [{ $eq: ["$" + field, boundary] }, { $ifNull: ["$" + count, 0] }, 0],
    });
    const update = [
      { $set: {
        second, minute, day,
        secondCount: currentCount("second", second, "secondCount"), expiresAt: { $dateAdd: { startDate: "$$NOW", unit: "day", amount: 2 } },
        minuteCount: currentCount("minute", minute, "minuteCount"),
        dayCount: currentCount("day", day, "dayCount"),
        leases: { $filter: { input: { $ifNull: ["$leases", []] }, as: "lease", cond: { $gt: ["$$lease.until", "$$NOW"] } } },
      } },
      { $set: { admitted: { $and: [
        { $lt: ["$secondCount", burst] }, { $lt: ["$minuteCount", minuteLimit] }, { $lt: ["$dayCount", dayLimit] },
        { $lt: [{ $size: "$leases" }, concurrency] },
      ] } } },
      { $set: {
        secondCount: { $add: ["$secondCount", { $cond: ["$admitted", 1, 0] }] },
        minuteCount: { $add: ["$minuteCount", { $cond: ["$admitted", 1, 0] }] },
        dayCount: { $add: ["$dayCount", { $cond: ["$admitted", 1, 0] }] },
        leases: { $cond: ["$admitted", { $concatArrays: ["$leases", [{
          id: lease, until: { $dateAdd: { startDate: "$$NOW", unit: "minute", amount: 3 } },
        }]] }, "$leases"] },
      } },
      { $unset: "admitted" },
    ];

    let record;
    try {
      await ready();
      const options = { upsert: true, returnDocument: "after", maxTimeMS: 2000 };
      try {
        record = await collection.findOneAndUpdate({ _id: id }, update, options);
      } catch (error) {
        if (error.code !== 11000) throw error;
        record = await collection.findOneAndUpdate({ _id: id }, update, { ...options, upsert: false });
      }
    } catch {
      throw new ApiError(503, "provider_quota_unavailable", "Provider usage protection is temporarily unavailable.");
    }
    if (!record?.leases?.some(({ id }) => id === lease)) {
      throw new ApiError(429, "provider_quota_exhausted", "This provider is temporarily at its shared request limit. Try again later.");
    }

    return async () => {
      try {
        await collection.updateOne({ _id: id }, { $pull: { leases: { id: lease } } }, { maxTimeMS: 2000 });
      } catch {
        // The database lease expires even if release fails or the process stops.
      }
    };
  };
}

export const acquireUpstream = createUpstreamAdmission();
