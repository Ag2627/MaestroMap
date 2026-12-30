import { activityEventId } from "./calendarEvents.js";

export const calendarScope = "https://www.googleapis.com/auth/calendar.app.created";
const marker = "MaestroMap itinerary export calendar (v1)";
const root = "https://www.googleapis.com/calendar/v3/calendars";
const confirmedId = (id) => typeof id === "string" && id.length <= 1024
  && /^[^\s/@]+(?:@[^\s/@]+)?$/.test(id) && id !== "primary" && id !== "." && id !== "..";

class CalendarError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function calendarClient(token, fetchGoogle = fetch) {
  async function request(path, { method = "GET", body, signal } = {}) {
    if (!token?.value || token.expiresAt <= Date.now()) {
      throw new CalendarError("expired", "Google Calendar authorisation expired. Reconnect to continue.");
    }
    const deadline = AbortSignal.timeout(12000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response;
    try {
      response = await fetchGoogle(root + path, {
        method, signal: combined, redirect: "error", credentials: "omit",
        headers: { Authorization: "Bearer " + token.value, ...(body && { "Content-Type": "application/json" }) },
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch {
      if (signal?.aborted) throw new CalendarError("cancelled", "Calendar export stopped.");
      throw new CalendarError("unknown_outcome", "Google Calendar did not confirm the request. Retry after checking the result.");
    }

    if (response.status === 401) throw new CalendarError("expired", "Google Calendar authorisation expired. Reconnect to continue.", 401);
    if (response.status === 403) {
      const error = await response.json().catch(() => null);
      const reason = error?.error?.errors?.[0]?.reason;
      if (["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"].includes(reason)) {
        throw new CalendarError("quota", "Google Calendar quota exceeded. Try again later.", 403);
      }
      throw new CalendarError("permission", "Google denied access to this calendar. Check consent and the Google account.", 403);
    }
    if (response.status === 429) throw new CalendarError("quota", "Google Calendar quota exceeded. Try again later.", 429);
    if (!response.ok) throw new CalendarError("google_http", "Google Calendar returned HTTP " + response.status + ".", response.status);
    try {
      return await response.json();
    } catch {
      throw new CalendarError("unknown_outcome", "Google Calendar returned an unreadable response.");
    }
  }

  function calendarPath(id) {
    if (!confirmedId(id)) throw new CalendarError("calendar_id", "Enter the exact Calendar ID of a MaestroMap export calendar.");
    return "/" + encodeURIComponent(id);
  }

  return {
    async verifyCalendar(id, signal) {
      const result = await request(calendarPath(id), { signal });
      if (result?.id !== id || result?.description !== marker) {
        throw new CalendarError("calendar_mismatch", "The calendar was not identified as a MaestroMap export calendar.");
      }
      return result.id;
    },
    async createCalendar(timeZone, signal) {
      const result = await request("", { method: "POST", body: { summary: "MaestroMap Trips", description: marker, timeZone }, signal });
      if (!confirmedId(result?.id) || result?.description !== marker) {
        throw new CalendarError("unknown_outcome", "Google did not confirm the new MaestroMap calendar.");
      }
      return result.id;
    },
    async writeEvent(calendarId, resource, signal) {
      const path = calendarPath(calendarId) + "/events";
      const expected = resource.extendedProperties.private;
      const isExpected = (event) => event?.id === resource.id && event?.status !== "cancelled"
        && Object.entries(expected).every(([key, value]) => event?.extendedProperties?.private?.[key] === value);
      try {
        const inserted = await request(path + "?sendUpdates=none", { method: "POST", body: resource, signal });
        if (!isExpected(inserted)) throw new CalendarError("unknown_outcome", "The inserted event could not be confirmed.");
        return "created";
      } catch (error) {
        if (error.status !== 409) throw error;
        const existing = await request(path + "/" + resource.id, { signal });
        if (!isExpected(existing)) throw new CalendarError("event_conflict", "An event with this ID does not match the MaestroMap activity.");
        return "existing";
      }
    },
  };
}

export function withCalendarLock(key, action) {
  return globalThis.navigator?.locks ? navigator.locks.request(key, { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error("Another Calendar action is already running in this browser.");
    return action();
  }) : action();
}

export async function createExportCalendar(client, links, timeZone, signal) {
  if (links.read()) throw new Error("A calendar is already linked or creation needs to be checked.");
  // Google assigns the calendar ID. A durable pending marker blocks blind recreation after an uncertain response.
  links.write({ pending: true });
  try {
    const id = await client.createCalendar(timeZone, signal);
    links.write({ id });
    return id;
  } catch (error) {
    if (error.code === "expired" || error.code === "permission" || error.code === "quota"
      || [400, 404].includes(error.status)) links.write(null);
    throw error;
  }
}

export async function syncCalendar({ client, calendarId, tripId, rows, signal, onProgress = () => {} }) {
  const deadline = AbortSignal.timeout(120000);
  const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
  await client.verifyCalendar(calendarId, lifetime);
  const results = [];
  const counts = { created: 0, existing: 0, skipped: 0, failed: 0 };
  let blocked;
  for (const row of rows) {
    let result = { title: row.title, key: row.key };
    if (row.skipped) result = { ...result, status: "skipped", message: row.skipped };
    else {
      try {
        if (lifetime.aborted) throw new CalendarError("cancelled", "Calendar export stopped or reached its deadline.");
        if (blocked) throw blocked;
        const id = await activityEventId(tripId, row.key);
        const resource = {
          ...row.resource, id, extendedProperties: { private: { maestroMapVersion: "1", maestroMapActivity: id } },
        };
        result.status = await client.writeEvent(calendarId, resource, lifetime);
      } catch (error) {
        if (["permission", "expired", "quota", "cancelled"].includes(error.code)) blocked = error;
        result = { ...result, status: "failed", code: error.code, message: error.message };
      }
    }
    counts[result.status]++;
    results.push(result);
    onProgress({ ...counts });
  }
  return { ...counts, results, authorisationExpired: blocked?.code === "expired" };
}
