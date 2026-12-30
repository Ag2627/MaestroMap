# Phase 02 trip contracts

MaestroMap builds one internal, JSON-serialisable context for each `POST /trip/plan` request. It validates the request and each result with Joi. The context contains application data for the current run. It has no Express objects, provider credentials, or raw provider responses.

## Existing endpoint contracts

| Endpoint or family | Current input and response |
|---|---|
| `POST /trip/plan` | The dashboard sends origin and destination names, `startDate`, and `endDate`. The `date` alias supplies either missing date. The response has a combined summary, the first weather row, event cards, formatted route distances and durations, an INR estimate or `null`, and legacy partial and agent status fields. Phase 02 adapts this endpoint to the shared context. |
| `POST /trip/weather` and `/trip/events` | Destination name or named coordinates, ISO date-only boundaries, and optional IANA timezone. Each returns its own `tripPlan` and agent data. Weather returns a list of days. Events return date cards with display-time labels. |
| `POST /trip/find` | Origin and destination strings and a Google Routes mode. Returns `distanceMeters`, a protobuf duration such as `7200s`, and optional encoded polylines. The route and cost screens keep their existing rendering and heuristics. |
| `POST /trip/googleplaces`, `/trip/topplaces`, `/trip/opentripplaces` | Destination coordinates use `lat` and `lon`. Provider-specific options include radius, category, sorting, and limit. Responses are place lists with provider-specific location fields and, where available, photo links. `GET /trip/place-photo` still uses signed references. |
| `POST /trip/city-code`, `/trip/top-hotel-price-range`, `/trip/test-flight` | City lookup accepts a name. Hotel search uses a city code, check-in and check-out dates, optional adult count, and currency. The flight lookup uses IATA codes and returns an INR amount or `null`. Standalone amounts are existing provider-facing decimal currency values. |
| `POST /trip/compare` | Uses the same canonical fields to build two independent trip contexts with shared inputs. See the [comparison contract](destination-comparison.md). |
| `POST /trip/plan-trip` | Comparison uses two named coordinate objects with `lat` and `lon`, plus a traveller category. It returns the existing attraction comparison. |
| `/itinerary/generate`, `/itinerary/save`, `/itinerary/my-trips`, `/itinerary/:id` | Generation uses `lat` and `lng`, number of days, and travel style. Existing saved records use `destinationName` and `itineraryData`. Calendar dates and time zone are handled separately by the client. |
| `GET /myApi/events` | City, optional ISO date-only bounds, and limit. MongoDB includes overlapping events with known end dates and uses UTC boundaries. |

Existing standalone endpoints keep their response shapes. Authentication, the shared per-user provider rate limit, request-size limits, and provider cancellation remain at the existing boundaries.

## Canonical request

**Illustrative request.** The fields may be sent to `POST /trip/plan`.

```json
{
  "origin": { "name": "Pune", "coordinates": { "latitude": 18.52, "longitude": 73.86 } },
  "destination": { "name": "Mumbai", "coordinates": { "latitude": 19.08, "longitude": 72.88 } },
  "startDate": "2027-01-15",
  "endDate": "2027-01-17",
  "travellerCount": 2,
  "transportModes": ["DRIVE", "TRANSIT"],
  "currency": "INR",
  "totalBudget": { "amountMinor": 2500000 },
  "preferences": { "interests": ["museums", "food"], "accommodationStyle": "budget hotel" },
  "timeZone": "Asia/Kolkata"
}
```

- `destination.name`, `startDate`, and `endDate` are required. `origin` is optional, so a destination-only request can still gather weather and events. Names and date boundaries may also arrive in the legacy string and `date` formats described above.
- Coordinate pairs are optional and must use numeric `latitude` and `longitude` in `[-90, 90]` and `[-180, 180]`. Zero is valid. An unresolved name remains a name. Resolved places record where their coordinates came from.
- Travel dates are real `YYYY-MM-DD` calendar days. They are ordered and inclusive, with one to 31 days per plan. No time-of-day or offset is inferred. An optional IANA `timeZone` informs Weather and Events day boundaries. See the [provider services](agent-services.md#data-quality-and-availability) for fallback date rules.
- `travellerCount` is optional and accepts an integer from one to 50. Preferences are optional and may include bounded interests, accommodation style, and notes. No traveller count, preference, budget, coordinates, or time zone is inferred when absent.
- `currency` defaults to `INR`. `transportModes` defaults to `["DRIVE"]`. Allowed values are `DRIVE`, `BICYCLE`, `WALK`, `TWO_WHEELER`, `TRANSIT`, or `FLIGHT`. The current planner queries the first supported route mode in the supplied order. `FLIGHT` can be stored as an intent, but uses the existing standalone flight workflow if needed.
- `totalBudget.amountMinor` is a non-negative integer in the request currency's minor units. For INR, `2500000` is ₹25,000. A budget is an input constraint. Optional `budgetOptions` supplies journey, room and pricing evidence for the [Budget Agent](budget-agent.md). Sending a different recognised currency does not convert or imply pricing coverage.

`inputSources` records `provided`, `legacy_alias`, or `default` for each stored request field. Fields that were neither supplied nor defaulted are omitted. Legacy string inputs become location objects with a name. The normal form always includes explicit dates, reporting currency, and transport modes.

## Shared context

**Illustrative context excerpt during execution.** Nested provider result details are shown separately below.

```json
{
  "schemaVersion": 1,
  "runId": "2e6e7af0-1e2d-4807-a23d-355abdbd564a",
  "createdAt": "2027-01-10T12:00:00.000Z",
  "request": {
    "destination": { "name": "Mumbai" },
    "startDate": "2027-01-15",
    "endDate": "2027-01-17",
    "transportModes": ["DRIVE"],
    "currency": "INR"
  },
  "inputSources": {
    "destination": "provided",
    "startDate": "provided",
    "endDate": "provided",
    "transportModes": "default",
    "currency": "default"
  },
  "durationDays": 3,
  "locations": { "origin": null, "destination": null },
  "results": { "weather": null, "maps": null, "events": null, "budget": null, "itinerary": null },
  "agentStatuses": {
    "weather": "pending", "maps": "pending", "events": "pending", "budget": "not_run", "itinerary": "not_run"
  },
  "assumptions": ["INR is the default reporting currency.", "Driving is the default routing mode."],
  "limitations": [],
  "warnings": []
}
```

`createTripContext` creates the run ID, validates the normalized request, and sets up the five result slots. `incorporateAgentResult` validates one result and returns an updated context. A supplied coordinate pair takes precedence. Otherwise the planner records one shared destination resolution and its provenance when successful. The completed context carries a `locationResolution` object with the destination resolution status and optional safe reason. A successful resolution survives a later provider failure. Results for conflicting coordinates are excluded. The planner adds `completedAt` once the active agents settle. Contexts live for a single run. The current HTTP API returns the legacy projection.

## Agent result contracts

All results identify their `agent`, `status`, `collectedAt` timestamp, and `sources`. A source names the provider and dataset and records collection time. Where supplied, `observedAt` identifies an actual observation. Results may carry `assumptions`, `limitations`, and `warnings`. Every non-success status requires a safe `reason` with a `code` and `message`. Source lists are required for usable or successfully empty data and may be empty on failure or skip.

| Agent | Data shape and conventions |
|---|---|
| `weather` | `days[]` has a date, `forecast` or `climate_estimate` kind, Celsius minimum and maximum, and description. A forecast carries its target timestamp in `forecastForAt`. Climate rows carry a `climateMonth`. The service records `missingDates` and, when applicable, the `dayBoundary` basis. Incomplete forecasts or climate-only data give `partial` with an explanation when usable data exists. |
| `maps` | `alternatives[]` contains stable derived route IDs, actual transport mode, integer `distanceMeters`, numeric `durationSeconds`, source, and availability. Measurements can be `null`. Encoded geometry and description are optional. `segments[]` inside a route represents ordered consecutive legs when a provider supplies them. Current alternatives have no fabricated segments. |
| `events` | `events[]` contains a name, calendar date, source, and optional provider ID, event URL, venue, local-time label, and provider-supplied UTC timestamps. Event IDs are source-local. An empty successful inventory is distinct from a failed lookup. A populated local fallback after Ticketmaster failure is `partial`. |
| `budget` | The requested Budget Agent stage adds a validated breakdown, coverage, comparable candidates, and a recommendation where supported. Known subtotals remain separate from complete totals. [Budget details](budget-agent.md). |
| `itinerary` | `days[]` contain an ISO date and ordered activities. An activity can carry a title, location, description, timestamps, and price. The extended contract produces validated dated suggestions when requested. [Itinerary details](itinerary-agent.md). |

`Money` has `amountMinor`, `currency`, `priceType` (`estimate` or `quote`), and `scope` (`per_traveller` or `party`). Zero is a known zero amount. `null` represents a missing price. The current dashboard estimate stays the existing ₹12/km heuristic for the first returned driving route, rounded to whole rupees for the legacy response. It is treated as one vehicle for the party and does not verify capacity or provider fares. Other modes or reporting currencies get `null`. The compatibility adapter produces this estimate.

**Illustrative Maps result.** The quantities below are examples, not provider measurements or quotes.

```json
{
  "agent": "maps",
  "status": "success",
  "collectedAt": "2027-01-10T12:00:02.000Z",
  "sources": [{ "provider": "Google Maps", "dataset": "routes", "collectedAt": "2027-01-10T12:00:02.000Z" }],
  "data": { "alternatives": [{
    "id": "route-1", "transportMode": "DRIVE",
    "distanceMeters": 150000, "durationSeconds": 7800,
    "availability": "available",
    "source": { "provider": "Google Maps", "dataset": "routes", "collectedAt": "2027-01-10T12:00:02.000Z" }
  }] }
}
```

| Status | Semantics |
|---|---|
| `success` | Usable data with no identified gap for the lookup. |
| `partial` | Usable data with a known coverage, quality, or provider limitation. |
| `empty` | A lookup succeeded and returned no usable matches. Data contains an empty collection and a reason. |
| `failure` | Configuration, provider failure, timeout, or invalid upstream data made the lookup unusable. No result data is attached. A successful location resolution can still be retained separately. |
| `skipped` | The planner did not call the provider because a prerequisite such as an origin or routable mode was absent. |
| `pending`, `not_run` | Context-only entries before a result arrives or for domains that this planner does not execute. |

## Execution and compatibility

Phase 02 introduced validation, the run context and the dashboard response adapter. Phase 03 passes the relevant locations, date range or mode to shared [provider services](agent-services.md). Weather and configured Ticketmaster reuse one destination resolution. Address-based Routes and eligible local events can run without a geocode. The planner incorporates each validated result and projects the context into the existing response. Provider calls share the Phase 01B abort deadline.

The response still provides `success`, `partial`, `tripPlan`, `agentStatuses`, formatted route figures, the first weather day, and the existing HTTP error envelope. The public `partial` flag continues to mean an agent failed or routing was skipped. A domain-level `partial` or `empty` result preserves the legacy per-agent success label. If no attempted agent succeeds, the legacy failure precedence and HTTP statuses remain.

Future MCP tools can reuse the request schemas, relevant context slices, and domain result validation around the provider services. These objects are internal application contracts. MCP initialization, transport, discovery, tool invocation, and protocol error mapping require a separate integration.
