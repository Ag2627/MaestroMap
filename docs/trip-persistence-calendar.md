# Trip persistence and Google Calendar export

## Existing records and API compatibility

MaestroMap already saved standalone itineraries in the MongoDB `itineraries` collection. Legacy documents have `user`, `destinationName`, `itineraryData` and `createdAt`. The saved itinerary is a sequence of relative days. Earlier Calendar export assigned fixed clock blocks, used the browser timezone, and reused the first calendar with a matching title. Saving and exporting remain independent user actions.

| API | Behaviour |
| --- | --- |
| `POST /trip/plan?snapshot=1` | Runs the authenticated planner. On a successful planning response, adds `snapshot` for saving, or `snapshotUnavailable` if a valid bounded snapshot could not be produced. The normal summary fields and quota admission stay the same. |
| `POST /itinerary/save-plan` | Accepts JSON `{snapshot, idempotencyKey}`. Returns `201 {id, schemaVersion: 2, reused: false}` on creation or `200 {id, schemaVersion: 2, reused: true}` on replay. Returns `409 save_key_conflict` when a key is reused for a different payload. |
| `POST /itinerary/save` | Keeps the existing `{destinationName, itineraryData}` input and HTTP 201 success message. The response also supplies `id` so the original itinerary screen can export the saved record. |
| `GET /itinerary/my-trips?limit=100&offset=0` | Returns `{itineraries}` sorted newest first. Version 2 entries expose a summary with destination, optional origin, dates and timestamps. Legacy entries retain their original fields. The allowed limit is 1 to 100 and offset 0 to 10,000. |
| `GET /itinerary/:id` | Returns the complete owner-scoped record. Version 2 records include `snapshot`. Legacy records contain `itineraryData` and may omit `schemaVersion`. |
| `DELETE /itinerary/:id` | Deletes the user's own saved record. Calendar entries already exported are managed separately in Google Calendar. |

All save, list, detail and delete operations use the verified MaestroMap JWT. The API derives ownership from the token. Unknown owner fields in a versioned request are rejected. Missing and other users' details or deletes both return 404. There is no migration or backfill. Versioned saved records are immutable through this API. To preserve an updated trip as a separate revision, use a fresh UUIDv4 key and save a new record.

## Version 2 evidence

The snapshot contains its version, original run ID and planning timestamp when supplied, validated trip dates, origin and destination, traveller details, preferences, currency, party budget, transport preferences, optional resolved locations, and applicable Weather, Maps, Events, Budget and Itinerary results. It carries the domain status, warnings, assumptions, source metadata and collection time that were available when the plan was made. The response omits route geometry, external event URLs, input-only agent options and internal execution traces. The versioned endpoint has a 256 KiB JSON limit and validates against the existing trip and agent schemas with additional date, scope and content bounds. Other JSON endpoints retain their existing request limits.

A save marks the data `client_submitted_snapshot`. Provider labels and quote types are historical claims included in the snapshot. The save endpoint validates their structure and associations and makes no new verification of provider origin, quotes or availability. Weather forecasts and prices may become stale. Detail and list requests only read MongoDB. They do not refresh forecasts, prices or itineraries.

For an illustrative save, first call `POST /trip/plan?snapshot=1` as usual, then submit its returned `snapshot` unchanged with a generated UUIDv4:

```js
const plan = await apiPost("/trip/plan?snapshot=1", {
  origin: "Demo Junction",
  destination: "Demo Seaside",
  startDate: "2027-02-27",
  endDate: "2027-02-28",
  timeZone: "Asia/Kolkata",
  itineraryOptions: {}
});
const idempotencyKey = crypto.randomUUID();
const saved = await apiPost("/itinerary/save-plan", { snapshot: plan.snapshot, idempotencyKey });
```

Keep the same key and payload for a retry. MongoDB's existing unique document ID arbitrates concurrent submissions using an owner-and-key-derived ID. A stored digest distinguishes retry payloads from changed content. Object key order is immaterial. No new collections or indexes are required.

## OAuth and calendar selection

Enable the Calendar API in the Google Cloud project used by the existing web OAuth client. Add the deployed frontend and local development origins (for example, `http://localhost:5173`) to the client's **Authorized JavaScript origins**. Configure the OAuth consent screen to request `https://www.googleapis.com/auth/calendar.app.created`. When using a consent screen in testing, add the designated Google test accounts. Set `VITE_GOOGLE_CLIENT_ID` to the public web OAuth client ID and rebuild the frontend. Follow the Google console's consent publishing and verification requirements for your own project and audience.

MaestroMap requests only `calendar.app.created`. Google documents this scope for creating a secondary calendar, retrieving its properties, and inserting and retrieving events for verification. The Calendar List API does not offer this app-only scope. The UI uses an exact, known calendar ID and an application marker in the calendar description. It can create a secondary calendar with explicit consent or verify an ID entered from Google Calendar's **Settings > Integrate calendar**. A shared display name alone is never used. Prior calendars made by the old broad-scope export may lack the marker and are kept separate. [Scopes](https://developers.google.com/workspace/calendar/api/auth), [calendar insert](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/insert), [calendar get](https://developers.google.com/workspace/calendar/api/v3/reference/calendars/get), [calendar list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list), [event insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [event get](https://developers.google.com/workspace/calendar/api/v3/reference/events/get).

The Calendar access token stays in browser memory and expires or is cleared when the user disconnects or leaves the export panel. Google and MaestroMap authorisation are separate. The browser stores only the selected calendar ID or a creation-pending flag under the signed-in MaestroMap account. Reconnecting with another Google account still requires the same calendar to pass Google's access check and the app marker check. Browser Web Locks are used where supported to block concurrent export actions across tabs. The panel always guards concurrent actions within its own screen.

## Dates, activity conversion and reminders

- Dated plans use the saved itinerary dates and destination time zone. If the zone is absent, enter it before export. The export preview uses the same zone as conversion.
- Valid recorded UTC start and end instants take precedence when consistent with the itinerary. Suggested local windows are converted using the destination IANA zone. A nonexistent daylight-saving time or ambiguous repeated clock time without validated absolute timing is skipped. A midnight end can use the following local date. Timed events send RFC3339 instants and the destination zone fields.
- Untimed activities are skipped by default. Selecting all-day suggestions sends date-only boundaries with the next calendar date as the exclusive end. Legacy itineraries require a manually selected start date and time zone. Their available relative-day visits can be exported as all-day suggestions. Calendar titles and descriptions label the suggestions as tentative and omit budgets, quotes and private preferences.
- The UI defaults to a popup 60 minutes before the event. Review the method and offset or choose no reminder. Google supports popup and email reminders from 0 to 40,320 minutes before the start, with up to five overrides. The current UI supplies one override. Confirming an event insertion or configuring a reminder does not verify delivery. Google handles delivery according to the user's Calendar, account and notification settings. For all-day entries, the selected Calendar's settings can affect reminder timing. [Event resource and reminder rules](https://developers.google.com/workspace/calendar/api/v3/reference/events).

## Repeat exports and recovery

Event IDs are lowercase hexadecimal SHA-256 digests of a version tag, stable saved-trip ID, activity occurrence date and stable activity reference. Lowercase hexadecimal fits Google's accepted event ID alphabet. An identical export to the same calendar reuses the IDs. Changing a legacy export's selected starting day creates different dated occurrences. A newly saved trip gets different IDs even for equivalent activities.

Each insert sends private version and activity metadata. After a duplicate-ID response, the app fetches that exact event on the verified calendar and checks its metadata. Unrelated conflicts are reported individually. A later retry can count confirmed events as already existing and insert previously failed entries. Existing entries retain any edits made in Google Calendar, including time and reminder changes. No event is automatically updated or deleted. Individual requests have timeouts and export has a two-minute deadline. OAuth expiry and quota or permission failures stop further writes while preserving the results already confirmed. [Google Calendar error handling](https://developers.google.com/workspace/calendar/api/guides/errors).

Calendar creation differs because Google assigns the ID. The browser records a pending marker before sending the create request. When the response is ambiguous, it blocks another creation. Open Google Calendar, check for **MaestroMap Trips**, then verify and link its exact ID. If nothing was created, explicitly clear the pending browser link before trying again. Clearing the link does not change any Google Calendar resource. If you switch browsers or clear browser storage, use the same exact ID to resume against the original calendar.

## Manual verification with a test Google account

1. Configure the test origins, client ID and consent screen. Create a dated itinerary in the dashboard, save it, and open it from **My Trips**. Open an existing legacy trip and check that its relative days are displayed.
2. Review a timed itinerary with a time zone different from the browser's. Export a test activity and compare the date, time, time zone and tentative status in Google Calendar. Try one untimed activity with all-day export enabled. Check the calendar's reminder settings.
3. Repeat export against the same calendar. Confirm the activities report as existing and the Calendar shows one event per activity. Reconnect after revoking consent or switching accounts and verify that the app reports access issues without creating another calendar.
4. Simulate a network interruption during Calendar creation and recover using the exact linked Calendar ID. Interrupt an event export after the first insertion and repeat it to check partial recovery. Verify no automatic Calendar changes when deleting a saved trip.

Run `npm test` in `Client` for mocked Calendar requests and conversion tests. The backend suite exercises snapshots with mocked providers. To also run the concurrency and projection test against an isolated local MongoDB process, set `MAESTROMAP_TEST_MONGOD` to the local `mongod` executable before running the backend suite. It uses a temporary directory and a loopback-only listener.
