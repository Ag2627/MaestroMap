import assert from "node:assert/strict";
import test from "node:test";
import { activityEventId, calendarPreview, validateReminders } from "../src/utils/calendarEvents.js";
import { calendarClient, createExportCalendar, syncCalendar } from "../src/utils/GoogleCalendar.js";

const calendar = "test-calendar@group.calendar.google.com";
const tripId = "65a000000000000000000010";
const activity = (referenceId, start, end, extra) => ({
  title: "Fictional " + referenceId, referenceId, ...(start && { schedule: { start, end } }), ...extra,
});
const trip = ({ timeZone = "Asia/Kolkata", date = "2027-02-27", activities = [activity("museum", "10:00", "11:00")] } = {}) => ({
  _id: tripId, destinationName: "Fixture City",
  snapshot: { request: { timeZone, totalBudget: { amountMinor: 459002, currency: "INR" } },
    results: { itinerary: { data: { details: { timeZone }, days: [{ date, activities, travel: "arrival_day" }] } } } },
});
const reminders = [{ method: "popup", minutes: 60 }, { method: "email", minutes: 1440 }];
const token = { value: "offline-google-token", expiresAt: Date.now() + 3_600_000 };
const response = (status, body) => Response.json(body, { status });

test("dated conversion uses local windows and authoritative instants without financial details", () => {
  const activities = [activity("museum", "10:00", "11:00", { location: { name: "Fixture gallery" } }),
    activity("evening", "22:00", "24:00", { startsAt: "2027-02-27T16:30:00Z", endsAt: "2027-02-27T21:00:00Z" })];
  const plan = calendarPreview(trip({ activities }), { timeZone: "Pacific/Honolulu", reminders });
  assert.equal(plan.timeZone, "Asia/Kolkata");
  const [first, last] = plan.rows.map(({ resource }) => resource);
  assert.deepEqual(first.start, { dateTime: "2027-02-27T04:30:00.000Z", timeZone: "Asia/Kolkata" });
  assert.deepEqual(first.end, { dateTime: "2027-02-27T05:30:00.000Z", timeZone: "Asia/Kolkata" });
  assert.equal(last.end.dateTime, "2027-02-27T21:00:00.000Z");
  assert.equal(first.status, "tentative");
  assert.equal(first.location, "Fixture gallery");
  assert.match(first.description, /travel day/);
  assert.doesNotMatch(JSON.stringify(plan), /459002|INR/);
  assert.deepEqual(first.reminders, { useDefault: false, overrides: reminders });
});

test("unknown times are skipped unless all-day export is selected and the end date is exclusive", () => {
  const dated = trip({ activities: [activity("unknown"), activity("missing-end", "10:00", null)] });
  assert.ok(calendarPreview(dated).rows.every(({ skipped }) => skipped));
  for (const { resource } of calendarPreview(dated, { allDay: true }).rows) {
    assert.deepEqual(resource.start, { date: "2027-02-27" });
    assert.deepEqual(resource.end, { date: "2027-02-28" });
  }
});

test("legacy export requires explicit dates and zones and contains no invented times", () => {
  const legacy = { _id: tripId, itineraryData: [{ day_number: 2, morning_visits: [{ name: "Fictional museum" }], evening_activity: "Free time" }] };
  assert.throws(() => calendarPreview(legacy), /time zone/i);
  assert.throws(() => calendarPreview(legacy, { timeZone: "UTC", startDate: "2027-02-29" }), /start date/i);
  assert.throws(() => calendarPreview(legacy, { timeZone: "Invalid/Zone", startDate: "2027-03-01" }), /time zone/i);
  const result = calendarPreview(legacy, { timeZone: "UTC", startDate: "2027-02-28", allDay: true });
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.rows[0].resource.start, { date: "2027-03-01" });
  assert.match(result.rows[0].resource.description, /undated/);
});

test("DST gaps and overlaps are skipped unless an absolute event time resolves the ambiguity", () => {
  const spring = calendarPreview(trip({
    date: "2027-03-14", timeZone: "America/New_York",
    activities: [activity("invalid", "02:30", "03:30"), activity("valid", "01:30", "03:30")],
  }));
  assert.match(spring.rows[0].skipped, /ambiguous|does not exist/);
  assert.equal(spring.rows[1].resource.start.dateTime, "2027-03-14T06:30:00.000Z");
  assert.equal(spring.rows[1].resource.end.dateTime, "2027-03-14T07:30:00.000Z");
  const startsAt = "2027-11-07T06:30:00Z", endsAt = "2027-11-07T07:30:00Z";
  const fall = calendarPreview(trip({
    date: "2027-11-07", timeZone: "America/New_York", activities: [
      activity("ambiguous", "01:30", "02:30"), activity("explicit", "01:30", "02:30", { startsAt, endsAt }),
      activity("mismatch", "00:30", "02:30", { startsAt, endsAt }),
    ],
  }));
  assert.match(fall.rows[0].skipped, /ambiguous/);
  assert.equal(fall.rows[1].resource.start.dateTime, "2027-11-07T06:30:00.000Z");
  assert.match(fall.rows[2].skipped, /does not match/);
});

test("event IDs are stable across retries and change for a new saved trip or activity", async () => {
  const { rows: [first] } = calendarPreview(trip());
  const id = await activityEventId(tripId, first.key);
  assert.match(id, /^[a-v0-9]{5,1024}$/);
  assert.equal(id, await activityEventId(tripId, first.key));
  assert.notEqual(id, await activityEventId(tripId, first.key + ":different"));
  assert.notEqual(id, await activityEventId("65a000000000000000000011", first.key));
  await assert.rejects(activityEventId("not-saved", first.key), /save the itinerary/i);
});

test("reminders enforce the documented offsets, methods and uniqueness", () => {
  assert.deepEqual(validateReminders([]), { useDefault: false, overrides: [] });
  assert.equal(validateReminders([{ method: "email", minutes: 40320 }]).overrides.length, 1);
  for (const value of [[{ method: "sms", minutes: 5 }], [{ method: "popup", minutes: -1 }],
    [{ method: "popup", minutes: 40321 }], [{ method: "popup", minutes: 5.5 }], [...reminders, reminders[0]]]) {
    assert.throws(() => validateReminders(value), /reminders/i);
  }
});

function fixtureGoogle({ failSecond = false, foreign = false, expired = false } = {}) {
  const events = new Map(), calls = [];
  const client = calendarClient(token, async (url, options) => {
    const parsed = new URL(url);
    calls.push([options.method, parsed.pathname]);
    assert.equal(parsed.hostname, "www.googleapis.com");
    assert.equal(options.headers.Authorization, "Bearer " + token.value);
    const [id, resource, eventId] = parsed.pathname.split("/").slice(4).map(decodeURIComponent);
    if (!id) return response(200, { id: calendar, description: JSON.parse(options.body).description });
    if (id !== calendar) return response(404, {});
    if (!resource) return response(200, { id, summary: "MaestroMap Trips",
      description: foreign ? "Another calendar" : "MaestroMap itinerary export calendar (v1)" });
    if (expired) return response(401, { error: "Private provider diagnostic" });
    if (options.method === "GET") return events.has(eventId) ? response(200, events.get(eventId)) : response(404, {});
    assert.equal(parsed.searchParams.get("sendUpdates"), "none");
    const event = JSON.parse(options.body);
    if (events.has(event.id)) return response(409, {});
    if (failSecond && event.summary.includes("second")) {
      failSecond = false;
      return response(503, { error: "Private provider diagnostic" });
    }
    events.set(event.id, event);
    return response(200, event);
  });
  return { events, calls, client };
}
const preview = () => calendarPreview(trip({ activities: [
  activity("first", "10:00", "11:00"), activity("second", "12:00", "13:00"), activity("unknown"),
] })).rows;
const sync = (client, rows = preview()) => syncCalendar({ client, calendarId: calendar, tripId, rows });
const counts = ({ created, existing, skipped, failed }) => [created, existing, skipped, failed];

test("partial export and repeated retry report exact counts and avoid duplicate event creation", async () => {
  const { client, events, calls } = fixtureGoogle({ failSecond: true });
  const first = await sync(client);
  assert.deepEqual(counts(first), [1, 0, 1, 1]);
  assert.doesNotMatch(JSON.stringify(first), /Private provider diagnostic/);
  assert.deepEqual(counts(await sync(client)), [1, 1, 1, 0]);
  assert.deepEqual(counts(await sync(client)), [0, 2, 1, 0]);
  assert.equal(events.size, 2);
  assert.ok(calls.some(([method, path]) => method === "GET" && /\/events\/[\da-f]+$/.test(path)));
});

test("private metadata distinguishes unrelated event conflicts and same-name calendars", async () => {
  const { client, events } = fixtureGoogle();
  const [row] = preview();
  const id = await activityEventId(tripId, row.key);
  events.set(id, { id, summary: "Unrelated event" });
  const outcome = await sync(client, [row]);
  assert.equal(outcome.results[0].code, "event_conflict");
  assert.deepEqual(events.get(id), { id, summary: "Unrelated event" });
  const unrelated = fixtureGoogle({ foreign: true });
  await assert.rejects(sync(unrelated.client), { code: "calendar_mismatch" });
  assert.equal(unrelated.calls.length, 1);
  await assert.rejects(client.verifyCalendar("primary"), { code: "calendar_id" });
});

test("ambiguous calendar creation requires manual recovery instead of automatic creation", async () => {
  let state, attempts = 0;
  const links = { read: () => state, write: (value) => { state = value; } };
  const client = calendarClient(token, async () => { attempts++; throw new Error("Lost connection"); });
  await assert.rejects(createExportCalendar(client, links, "UTC"), { code: "unknown_outcome" });
  assert.deepEqual(state, { pending: true });
  await assert.rejects(createExportCalendar(client, links, "UTC"), /creation needs to be checked/);
  assert.equal(attempts, 1);
  const fixture = fixtureGoogle();
  links.write({ id: await fixture.client.verifyCalendar(calendar) });
  assert.equal(state.id, calendar);
  links.write(null);
  assert.equal(await createExportCalendar(fixture.client, links, "UTC"), calendar);
});

test("authorisation expiry and permission errors halt writes without exposing upstream details", async () => {
  const { client, calls } = fixtureGoogle({ expired: true });
  const failed = await sync(client);
  assert.equal(failed.authorisationExpired, true);
  assert.deepEqual(counts(failed), [0, 0, 1, 2]);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(failed), /Private provider diagnostic/);
  await assert.rejects(sync(calendarClient({ ...token, expiresAt: 0 }, () => assert.fail("Unexpected API call"))), { code: "expired" });
  const rejected = calendarClient(token, async () => response(403, { error: { message: "Secret" } }));
  await assert.rejects(sync(rejected), { code: "permission" });
  const quota = calendarClient(token, async () => response(403, { error: { errors: [{ reason: "rateLimitExceeded" }] } }));
  await assert.rejects(sync(quota), { code: "quota" });
});

test("restricted provider listings in older saved plans are visible but skipped in Calendar export", () => {
  const result = calendarPreview(trip({ activities: [
    activity("restricted", "09:00", "10:00", { source: { provider: "Ticketmaster" } }),
    activity("caller", "11:00", "12:00", { source: { provider: "User" } }),
  ] }));
  assert.match(result.rows[0].skipped, /provider listing/i);
  assert.equal(result.rows[0].resource, undefined);
  assert.equal(result.rows[1].resource.status, "tentative");
});
