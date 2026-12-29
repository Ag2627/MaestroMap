# Phase 03 provider services

MaestroMap exposes the Weather, Maps and Events functions as JavaScript application services. They accept validated domain inputs, return the [Phase 02 result contracts](trip-context.md), and can run independently of Express. REST remains responsible for authentication, rate limits, HTTP validation and legacy projections.

## Calling the services

| Export | Input | Result and injectable dependencies |
|---|---|---|
| `resolveLocation` in `Server/services/location.js` | A location name or `{ name, coordinates? }` | A `resolved`, `ambiguous`, `unavailable`, or `failure` result with source and optional safe reason. Accepts `signal`, `http` and `getKey`. |
| `getWeather` in `Server/agents/Weather.js` | `{ destination, startDate, endDate, timeZone? }` | Weather result with sorted days, missing dates, and date-boundary basis when available. Accepts `signal`, a shared `resolution` or `resolve`, `http`, `getKey` and `now`. |
| `getMaps` in `Server/agents/MapAgent.js` | `{ origin, destination, transportMode? }` | Maps result with independent alternatives, numeric metres and seconds, and optional encoded polylines. Accepts `signal`, `http` and `getKey`. |
| `getEvents` in `Server/agents/Events.js` | `{ destination, startDate, endDate, timeZone? }` | Events result with listings, source, and dates and timestamps when available. Accepts `signal`, a shared `resolution` or `resolve`, `http`, `getKey` and `findLocal`. |

Each function takes its dependencies as an optional second argument. `resolution` accepts either the resolved result or a promise for it. Coordinates use numeric `latitude` and `longitude`, including zero. Travel dates are inclusive, real ISO calendar dates. Validate input at the caller boundary with the existing Joi schemas. Pass a caller abort signal where one exists. Each service has a default deadline when called independently.

**Illustrative calls and output excerpts.** These places, dates and numbers illustrate the interfaces. They do not assert current provider coverage.

```js
const destination = { name: "Mumbai", coordinates: { latitude: 19.08, longitude: 72.88 } };
const visit = { destination, startDate: "2027-01-15", endDate: "2027-01-17", timeZone: "Asia/Kolkata" };
const resolution = resolveLocation(destination);
const [weather, maps, events] = await Promise.all([
  getWeather(visit, { resolution }),
  getMaps({ origin: "Pune", destination, transportMode: "DRIVE" }),
  getEvents(visit, { resolution }),
]);

// weather.status could be "partial" with data.missingDates: ["2027-01-17"].
// maps.data.alternatives[0] could have 150000 distanceMeters and 8400 durationSeconds.
// events.status could be "empty" with data.events: [] and reason.code: "no_events".
```

## Planning and REST

Previously Weather and configured Ticketmaster could geocode the same name independently, and standalone Routes duplicated the Maps provider request. Now `planTripContext` creates one resolution promise and starts address-based Maps independently. Weather and configured Ticketmaster consume the shared point. The MongoDB-only event search can start immediately. The planner validates results, records the location resolution status and provenance in the trip context, and uses the Phase 02 dashboard adapter.

- A supplied point is authoritative for coordinate-based requests. The input name is kept as its label and is not reverse geocoded. With a name only, the resolver requests at most five matches from OpenWeather. Identical points can collapse into one match. Distinct points, or incompatible country codes at one point, require a qualified place name or coordinates. The original and provider names are kept separately when they differ. The planner excludes Weather or Events results with coordinates that conflict with the shared point.
- An unsuccessful geocode does not block Maps or eligible local events. Ambiguity stops coordinate-dependent queries. If Ticketmaster is configured and receives an explicitly ambiguous resolution, the service withholds the local fallback because the requested destination is unresolved. If Ticketmaster is disabled, the local search uses the provided city, qualifiers and any supplied coordinates. Origin geocoding is left to Google Routes when an address is submitted. The route endpoint selected by Google can differ from the shared Weather and Events point.
- A single `PROVIDER_TIMEOUT_MS` planning deadline reaches all active services. The geocoding allowance is capped at half that budget and the Ticketmaster request at one third, subject to the remaining time. MongoDB uses a bounded query and receives the remaining abort signal. Timeouts and upstream errors return safe reason codes. The legacy planner can still return useful partial results or the established all-failed response.
- `POST /trip/weather` and `POST /trip/events` still return their existing `tripPlan` envelopes through the default `weatherAgent` and `eventAgent` adapters. They also accept a structured destination and optional IANA timezone. `POST /trip/find` reuses `getMaps` through `getRoutes`, which returns numeric metres, protobuf duration strings and encoded geometry. `GET /myApi/events` keeps its existing literal city search and response; date filtering now includes overlapping events. The route and cost screens retain their driving-distance heuristics and label them as estimates. The weather page uses general weather headings and labels monthly averages in the day descriptions.

## Data quality and availability

- **Weather.** OpenWeather daily forecasts use Unix target instants. A supplied destination IANA timezone takes precedence, followed by the provider UTC offset and then UTC. A fixed offset cannot model DST changes. Every available returned day inside the trip interval is retained. Trips that intersect the daily horizon get verified coverage only for returned dates. Outside the daily horizon the service can use a legacy monthly profile if it returns usable monthly metrics. Explicit month indexes or an assumed January-to-December sequence of exactly 12 unlabeled rows are accepted for legacy compatibility. Averages use the matching month across month or year boundaries and remain labelled historical estimates. Missing days stay missing. Missing keys, product access denial, an unsupported product response, network errors, timeouts and successful empty coverage have separate reason codes.
- **Maps.** The planner requests one supported preferred mode in request order and does not substitute driving for an unavailable mode. The current routes provider has regional coverage limits. Transit uses its current departure default, so routes are not evidence of service or fares on the trip dates. Alternatives stay separate, with IDs derived from the requested endpoints, mode and geometry or measurements. Missing distance and duration are `null`. The legacy dashboard may estimate INR using the first driving route. The standalone cost screen retains its existing fare heuristics based on driving distance.
- **Events.** Ticketmaster uses one page of up to 50 listings within 50 miles, allows a seven-day lookback for events already in progress, and widens the search by a day at each boundary when no trip timezone is supplied. Filtering uses UTC timestamps and the trip timezone where available, or the event local date and its provider timezone where available. Exact end timestamps are exclusive. An event with no usable end is matched on its known start day. Events that began before the bounded lookback may be missed. MongoDB uses city matching, known end dates, trip-local boundaries when available, and UTC otherwise. When both points are known, venues more than roughly 50 miles away are excluded; known conflicting countries are excluded. With no comparable points, supplied comma-separated regions must match known stored labels or country names/codes. Matching recurring occurrences remain distinct. Empty inventory, failed inventory and useful local fallback following a remote failure have different domain outcomes. The local inventory is curated and its coverage depends on stored records.

## Keys, billing and candidates

These are documentation findings. Account entitlements, live service coverage and production deployment were not tested.

- **OpenWeather** uses `OPENWEATHER_API_KEY`. The supported direct geocoder and the 16-day daily endpoint require a key. OpenWeather lists the daily 16-day product under its fixed-price plans. Current documentation for monthly statistics and the 30-day climate product describes different endpoints from the repository's legacy `/data/2.5/climate/month` path. Entitlement and shape for that path remain unverified. With no key, Weather is unavailable and name-only Ticketmaster cannot use this geocoder. Possible candidates include OpenWeather's five-day product and Open-Meteo, whose hosted free offering is limited to non-commercial use. Verify terms, forecast horizon, attribution and quotas before any change. [Geocoding](https://openweathermap.org/api/geocoding-api), [Daily forecast](https://openweathermap.org/api/forecast16), [Pricing](https://openweathermap.org/price), [Monthly statistics](https://openweathermap.org/api/statistics-api), [30-day product](https://openweathermap.org/api/forecast30?collection=current_forecast), [Five-day forecast](https://openweathermap.org/api/forecast5), [Open-Meteo pricing](https://open-meteo.com/en/pricing).
- **Google Maps Routes** uses `GOOGLE_MAPS_API_KEY`, an enabled Routes API, and a billing-enabled Google Cloud project. Request features can change the SKU, including two-wheeler routing. Availability varies by mode and region. With no key, route geometry and dependent driving estimates are unavailable. openrouteservice or self-hosted OSRM are candidates for road routes. Their quotas, attribution, profiles and transit gaps require separate review. [Google usage and billing](https://developers.google.com/maps/documentation/routes/usage-and-billing), [Compute Routes](https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes), [Vehicle modes](https://developers.google.com/maps/documentation/routes/vehicles), [openrouteservice plans](https://openrouteservice.org/plans/), [OSRM](https://project-osrm.org/).
- **Ticketmaster Discovery** uses `TICKETMASTER_API_KEY` and has rate and result limits, with inventory varying by market. Its existing `latlong` parameter is deprecated in favour of `geoPoint`; this phase retains the existing request parameter. MongoDB remains available for local event discovery when the key is absent or a lookup fails, subject to local inventory and a reachable database. Municipal open-data feeds and venue calendars are candidates where terms permit redistribution. [Ticketmaster Discovery API](https://www.developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/), [Discovery manual](https://developer.ticketmaster.com/products-and-docs/apis/discovery-manual/v2/), [Ticketmaster quotas](https://developer.ticketmaster.com/products-and-docs/apis/getting-started/).

## Future MCP registration

A future tool can reuse Joi input validation, pass the context slice and cancellation signal into the same exports, and validate the returned domain result. Tool registration, discovery, invocation, transport, protocol error mapping and access control at the MCP boundary belong to that integration.
