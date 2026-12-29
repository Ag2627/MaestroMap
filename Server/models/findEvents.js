import Event from "./Event.js";
import { shiftDate } from "../domain/trip/calendar.js";

export function findEvents({ city, startDate, endDate, startsAfter, endsBefore, exactCity = false, limit = 50, signal }) {
  const filter = {};
  if (city) {
    const literal = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter["venue.city"] = new RegExp(exactCity ? `^${literal}$` : literal, "i");
  }

  const start = startsAfter ?? (startDate && new Date(startDate));
  const end = endsBefore ?? (endDate && new Date(shiftDate(endDate, 1)));
  if (end) filter.startDate = { $lt: end };
  if (start) {
    filter.$or = [
      { startDate: { $gte: start } },
      { startDate: { $lt: start }, endDate: { $gt: start } },
    ];
  }

  return Event.find(filter).sort({ startDate: 1 }).limit(limit).maxTimeMS(4000).setOptions(signal ? { signal } : {});
}
