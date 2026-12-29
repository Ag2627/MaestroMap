import Event from "./Event.js";

export function findEvents({ city, startDate, endDate, limit = 50, signal }) {
  const filter = {};
  if (city) filter["venue.city"] = new RegExp(city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

  const dateQuery = {};
  if (startDate) dateQuery.$gte = new Date(startDate);
  if (endDate) {
    const endOfDay = new Date(endDate);
    endOfDay.setUTCHours(23, 59, 59, 999);
    dateQuery.$lte = endOfDay;
  }
  if (startDate || endDate) filter.startDate = dateQuery;

  return Event.find(filter).sort({ startDate: 1 }).limit(limit).maxTimeMS(4000).setOptions(signal ? { signal } : {});
}
