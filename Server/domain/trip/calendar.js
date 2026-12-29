import { DAY_MS } from "./primitives.js";

export const utcDate = (time) => new Date(time).toISOString().slice(0, 10);
export const shiftDate = (date, days) => utcDate(Date.parse(date) + days * DAY_MS);

export function calendar(timeZone, offsetSeconds) {
  if (timeZone) {
    let formatter;
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone, calendar: "iso8601", numberingSystem: "latn",
        year: "numeric", month: "2-digit", day: "2-digit",
      });
    } catch {
      // An unrecognised provider timezone cannot define calendar boundaries.
    }
    if (formatter) {
      const dateAt = (time) => {
        const fields = Object.fromEntries(formatter.formatToParts(time).map(({ type, value }) => [type, value]));
        return `${fields.year.padStart(4, "0")}-${fields.month}-${fields.day}`;
      };
      return {
        dateAt,
        startOfDay(date) {
          // Search for the first instant of the local date, including days with a DST transition at midnight.
          let low = Date.parse(date) - 2 * DAY_MS;
          let high = Date.parse(date) + 2 * DAY_MS;
          while (high - low > 1) {
            const mid = low + Math.floor((high - low) / 2);
            if (dateAt(mid) < date) low = mid;
            else high = mid;
          }
          return high;
        },
        basis: "time_zone",
      };
    }
  }

  const hasOffset = Number.isInteger(offsetSeconds) && Math.abs(offsetSeconds) <= 14 * 3600;
  const offset = hasOffset ? offsetSeconds * 1000 : 0;
  return {
    dateAt: (time) => utcDate(time + offset),
    startOfDay: (date) => Date.parse(date) - offset,
    basis: hasOffset ? "provider_offset" : "utc",
  };
}
