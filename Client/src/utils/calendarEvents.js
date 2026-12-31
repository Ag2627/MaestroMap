const dayMs = 86400000;
const hourMs = 3600000;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const instantPattern = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/;
const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

export function isCalendarDate(date) {
  return typeof date === "string" && datePattern.test(date) && !date.startsWith("0000")
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function shiftDate(date, count) {
  return new Date(Date.parse(date) + count * dayMs).toISOString().slice(0, 10);
}

export function validateReminders(reminders) {
  if (!Array.isArray(reminders) || reminders.length > 5 || reminders.some(({ method, minutes }) =>
    !["email", "popup"].includes(method) || !Number.isInteger(minutes) || minutes < 0 || minutes > 40320)
    || new Set(reminders.map(({ method, minutes }) => method + ":" + minutes)).size !== reminders.length) {
    throw new Error("Use up to five distinct email or popup reminders between 0 and 40320 minutes.");
  }
  return { useDefault: false, overrides: reminders };
}

function destinationClock(timeZone) {
  if (typeof timeZone !== "string" || !/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/.test(timeZone)) {
    throw new Error("Choose a destination time zone, such as Asia/Kolkata.");
  }
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, calendar: "iso8601", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  } catch {
    throw new Error("Choose a valid destination time zone.");
  }
  return (instant) => {
    const { year, month, day, hour, minute, second } = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return year.padStart(4, "0") + "-" + month + "-" + day + "T" + hour + ":" + minute + ":" + second;
  };
}

function localInstant(date, time, clock) {
  const local = date + "T" + time + ":00";
  const wall = Date.parse(local + "Z");
  // Nearby offsets expose both valid instants when a daylight-saving transition repeats a local time.
  const offsets = new Set([-48, -24, -12, 0, 12, 24, 48].map((hours) => {
    const probe = wall + hours * hourMs;
    return Date.parse(clock(probe) + "Z") - probe;
  }));
  const matches = [...offsets].map((offset) => wall - offset).filter((instant) => clock(instant) === local);
  return matches.length === 1 ? matches[0] : null;
}

function instant(value) {
  return instantPattern.test(value ?? "") && isCalendarDate(value.slice(0, 10)) ? Date.parse(value) : NaN;
}

function eventBounds(activity, date, clock, timeZone, allDay) {
  const { schedule, startsAt, endsAt } = activity;
  const nextDate = shiftDate(date, 1);
  if (!isCalendarDate(nextDate)) return { skipped: "The activity date cannot be exported." };
  if ((startsAt && !Number.isFinite(instant(startsAt))) || (endsAt && !Number.isFinite(instant(endsAt)))) {
    return { skipped: "Invalid recorded activity time." };
  }
  if (startsAt && endsAt) {
    const start = instant(startsAt);
    const end = instant(endsAt);
    const localStart = clock(start);
    if (localStart.slice(0, 10) !== date || end <= start
      || (schedule?.start && localStart.slice(11, 16) !== schedule.start)) {
      return { skipped: "Recorded time does not match the itinerary date or time zone." };
    }
    const localEnd = clock(end);
    if (schedule?.end && schedule.end !== "24:00" && localEnd.slice(0, 16) !== date + "T" + schedule.end) {
      return { skipped: "Recorded end does not match the itinerary time." };
    }
    return timedBounds(start, end, timeZone);
  }
  if (schedule?.start && schedule.end) {
    if (!timePattern.test(schedule.start) || (schedule.end !== "24:00" && !timePattern.test(schedule.end))) {
      return { skipped: "Invalid suggested time window." };
    }
    const start = localInstant(date, schedule.start, clock);
    const end = schedule.end === "24:00" ? localInstant(nextDate, "00:00", clock) : localInstant(date, schedule.end, clock);
    if (start === null || end === null) return { skipped: "The local time is ambiguous or does not exist in this time zone." };
    if (end <= start) return { skipped: "The activity must end after it starts." };
    return timedBounds(start, end, timeZone);
  }
  if (!allDay) return { skipped: "Start or end time unavailable. All-day suggestions are excluded." };
  if (clock(localInstant(date, "12:00", clock) ?? Date.parse(date)).slice(0, 10) !== date) {
    return { skipped: "The local date does not exist in this time zone." };
  }
  return { start: { date }, end: { date: nextDate } };
}

function timedBounds(start, end, timeZone) {
  const boundary = (value) => ({ dateTime: new Date(value).toISOString(), timeZone });
  return { start: boundary(start), end: boundary(end) };
}

function legacyDays(days, startDate) {
  if (!isCalendarDate(startDate)) throw new Error("Choose an explicit start date for this undated itinerary.");
  if (!Array.isArray(days)) throw new Error("The saved itinerary has no exportable days.");
  return days.slice(0, 7).map((day, index) => {
    const dayNumber = Number.isInteger(day.day_number) && day.day_number >= 1 && day.day_number <= 7 ? day.day_number : index + 1;
    const activities = [];
    const groups = [
      ["morning", day.morning_visits?.length ? day.morning_visits : day.morning_experience],
      ["afternoon", day.afternoon_visits?.length ? day.afternoon_visits : day.afternoon_indulgence],
      ["evening", [day.evening_activity || day.evening_affair]],
    ];
    for (const [period, visits] of groups) {
      if (!Array.isArray(visits)) continue;
      visits.slice(0, 6).forEach((visit, order) => {
        const title = text(typeof visit === "string" ? visit : visit?.name, 240);
        if (title && !/^(free time|no suggestion available)$/i.test(title)) {
          activities.push({ title, source: visit?.source, referenceId: "legacy:" + index + ":" + period + ":" + order + ":" + title });
        }
      });
    }
    return { date: shiftDate(startDate, dayNumber - 1), activities };
  });
}

export function calendarPreview(trip, { timeZone, startDate, allDay = false, reminders = [] } = {}) {
  const snapshot = trip.snapshot;
  const result = snapshot?.results.itinerary;
  const zone = result?.data?.details.timeZone ?? snapshot?.request.timeZone ?? timeZone;
  const clock = destinationClock(zone);
  const override = validateReminders(reminders);
  const days = snapshot ? result?.data?.days ?? [] : legacyDays(trip.itineraryData, startDate);
  const rows = [];
  for (const { date, activities, travel, weather } of days) {
    if (!isCalendarDate(date)) throw new Error("The itinerary contains an invalid calendar date.");
    for (const activity of activities) {
      const { referenceId } = activity;
      const title = text(activity.title, 240);
      if (!referenceId || !title) continue;
      const key = JSON.stringify([date, referenceId]);
      const row = { key, title, date, timing: activity.schedule ?? null };
      if (/^(ticketmaster|google places|open ?trip ?map)$/i.test(activity.source?.provider ?? "") ||
          (activity.source?.provider === "Google Maps" && activity.source.dataset === "nearby_search")) {
        rows.push({ ...row, skipped: "Provider listing is available in MaestroMap only." });
        continue;
      }
      const bounds = eventBounds(activity, date, clock, zone, allDay);
      if (bounds.skipped) {
        rows.push({ ...row, skipped: bounds.skipped });
        continue;
      }
      const description = [
        "Suggested activity from a saved MaestroMap itinerary. Check times and availability with the venue.",
        ...(!snapshot ? ["This itinerary was undated. Dates were selected for Calendar export."] : []),
        ...(travel && travel !== "none" ? ["This is a travel day. Allow time for your journey."] : []),
        ...(weather === "rain_forecast" ? ["The saved itinerary noted a rain forecast. Check updated conditions."] : []),
        ...(bounds.start.date ? ["Timing unavailable. Added as an all-day suggestion."] : []),
      ].join("\n");
      rows.push({ ...row, resource: {
        ...bounds, status: "tentative", summary: title, description,
        location: text(activity.location?.name ?? trip.destinationName, 200),
        reminders: override,
      } });
    }
  }
  return { timeZone: zone, rows };
}

export async function activityEventId(tripId, activityKey) {
  if (!/^[\da-f]{24}$/i.test(tripId)) throw new Error("Save the itinerary before exporting it.");
  const input = new TextEncoder().encode(JSON.stringify(["maestromap-calendar-v1", tripId.toLowerCase(), activityKey]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  // Lowercase hexadecimal is a subset of the characters Google accepts for client-assigned event IDs.
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
