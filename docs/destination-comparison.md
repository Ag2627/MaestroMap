# Evidence-based destination comparison

## HTTP contract

POST `/trip/compare` with the normal bearer token and a JSON body. Both sides share an explicit origin, inclusive ISO calendar dates (1 to 31 days), traveller count (1 to 50), a currency and one to six ordered transport preferences. Supply exactly two destinations. A location has a required `name` and optional numeric `coordinates` with `latitude` and `longitude`. A destination may supply its own IANA `timeZone`. Explicit coordinates are used as given, including zero. Identical coordinates or identical names when coordinates are unavailable are rejected during validation. When distinct labels resolve to the same exact coordinates, the endpoint returns `400 identical_destinations` before executing the travel tools.

Optional shared fields include `totalBudget.amountMinor` for the whole party, `preferences` (interests, accommodation style or notes), `journeyDirection` (one way or return), and `driving` (currency, fuel in minor units per litre, metres per litre and vehicle count). Use destination-specific `priceEvidence` for transport, accommodation, confirmation that lodging is unnecessary, local transport, food, activities, other expenses, event references or tolls. A toll is an amount per vehicle per leg. Enter zero for a known zero toll. The existing [Budget Agent contracts](budget-agent.md) apply, including id, date, occupancy and price-scope requirements. Currency mismatches and date or occupancy conflicts in individual options are rejected as candidate evidence and reported in the destination summary. Public requests cannot claim their own prices are provider quotes.

`priority` defaults to `balanced`. Other priorities are `lower_cost`, `shorter_travel`, `weather` and `events`. Set `weatherPreference` to `less_rain`, `warmer` or `cooler` for a directional weather evaluation. The current comparison page collects INR and optionally accepts each destination's journey fare or explicit driving assumptions. The API also accepts accommodation and expense evidence.

### Fictional request

```json
{
  "origin": { "name": "Demo Junction" },
  "destinations": [
    {
      "location": { "name": "Demo Seaside", "coordinates": { "latitude": 0, "longitude": 0 } },
      "timeZone": "UTC",
      "priceEvidence": {
        "transport": [
          {
            "id": "seaside-fare",
            "label": "Illustrative party fare",
            "mode": "DRIVE",
            "direction": "one_way",
            "departureDate": "2027-01-10",
            "price": { "currency": "INR", "amountMinor": 100000, "scope": "party" }
          }
        ]
      }
    },
    { "location": { "name": "Demo Hillside" } }
  ],
  "startDate": "2027-01-10",
  "endDate": "2027-01-11",
  "travellerCount": 2,
  "currency": "INR",
  "transportModes": ["DRIVE"],
  "journeyDirection": "one_way",
  "totalBudget": { "amountMinor": 150000 },
  "preferences": { "interests": ["museum"] },
  "priority": "lower_cost"
}
```

### Response

HTTP 200 wraps the completed evidence evaluation in `{ "comparison": { ... } }`. It includes the shared inputs, origin resolution and source, two destination records, execution mode, protocol execution counts, deadline status, comparable differences and a recommendation. The destination records carry weather days and provenance, individually identified route alternatives, event observations with venues, dates and sources, Budget Agent coverage and line items, and limitations. A call can evaluate `partial` or `unavailable` evidence. Inspect each result's status and limitations. A successful empty event inventory and a failed inventory are distinguishable. Validation, authentication, weighted admission and duplicate-location errors use the normal HTTP error contract.

Fictional response excerpt for the request above, assuming the compared fixture drives are 60 and 120 minutes and only one destination has a party fare. The excerpt omits the side-by-side evidence and most differences.

```json
{
  "comparison": {
    "scope": "dated_destination_comparison",
    "availability": "partial",
    "execution": { "mode": "mcp", "timedOut": false, "mcpInvocations": 8 },
    "differences": {
      "costs": {
        "currency": "INR", "scope": "party", "direction": null,
        "totalDeltaMinor": null, "components": []
      },
      "routes": [
        {
          "mode": "DRIVE", "aRouteId": "fictional-a", "bRouteId": "fictional-b",
          "durationDeltaSeconds": 3600, "distanceDeltaMeters": 60000
        }
      ]
    },
    "recommendation": {
      "status": "no_clear_winner",
      "destinationId": null,
      "reasons": [
        "The available advantages do not establish a winner for the selected priority.",
        "Demo Seaside has a shorter measured one-way route in the same transport mode.",
        "Complete travel costs are missing or have incompatible journey or lodging scopes."
      ]
    }
  }
}
```

## Evidence and recommendations

- **Weather.** Temperature minimums, maximums and conditions are shown per destination-local travel date. Use a supplied timezone where available. The weather service reports its day-boundary convention. Differences use matched actual forecast days. A weather recommendation requires forecasts across all requested dates and an explicit preference. Rain indicators are derived from recognizable forecast conditions. Unknown indicators and historical climate estimates are excluded from rain counts.
- **Routes.** Compare the quickest returned alternatives for each common mode, with metres and seconds and signed differences of the second destination minus the first. Rank travel time in the first common preferred mode. The existing Maps policy queries one supported preferred mode per destination. The displayed routes are one way. Transit is based on the provider's default departure and may lack date-specific schedules or fares.
- **Price.** Currency, party size and scope must agree. Intercity prices require the same explicit one-way or return direction. Accommodation prices require matched nights under the Budget Agent's date and occupancy checks. Comparable component prices can differ even when a complete estimate is unavailable. Complete party total differences require both destinations to have coverage across all categories, a matching declared journey direction and lodging scope. Amounts and deltas use integer minor units. Zero is a valid amount. An incomplete plan shows a known subtotal when evidence exists, with overall budget feasibility unknown. Evidence preserves whether prices were estimated, user supplied or actual provider quotes. Even complete estimates carry availability and price uncertainty.
- **Events.** Keep the event's date, venue, source and trusted admission price where present. Interests match against words or phrases in the listing name or description. An event recommendation requires comparable successful source inventories and a relevant match on one side. Counts do not establish an advantage across different or incomplete inventories.
- **Recommendations.** An explicit priority needs usable comparative evidence for its own dimension. Balanced mode can recommend a destination when all established advantages agree, and the recommendation is conditional on those comparisons. Conflicting advantages, ties and unavailable evidence can yield `no_clear_winner`. No composite score is used.

For a fictional fully priced example, suppose party estimates under equivalent one-way, occupancy and lodging assumptions are INR 8,200 for Demo Seaside and INR 7,600 for Demo Hillside. All six expense categories have evidence on both sides. The complete delta would be −60,000 minor units and the lower-cost priority would favour Demo Hillside. If its food and local transport costs were unknown, the comparison could still display comparable fares and an accommodation difference. The complete cost winner would be unavailable. An explicit shorter-travel priority could still favour Demo Seaside on the fixture routes above.

## Shared execution and quota

The route validates JWT and the request before checking the existing per-user provider bucket. One comparison takes two units in the same window used for single-unit provider routes. MongoDB checks and updates the two-unit charge atomically. A denied comparison leaves existing units intact and returns HTTP 429 with `Retry-After` before geocoding or tool execution. Both destination workflows reuse that admission.

Origin coordinates are shared across both contexts. When routing supports a requested mode, the orchestrator resolves a named origin once and falls back to the same address for both routes if unresolved. Each destination is resolved once, with the lookup shared by its own Weather and Events agents. Resolved points are also used for that side's Maps waypoint. Ambiguous or missing locations keep their explicit status. Existing address-based routes and qualified local event searches can still return results where their own evidence permits.

Both destinations use the existing planner and its validated agent results, under the server's `TRIP_PLANNER_EXECUTION=direct|mcp` setting. MCP mode opens the existing private in-process SDK transport for each context and discovers the tools. Each context can invoke `get_weather`, `get_routes`, `get_events` and then `optimise_budget` using that side's server-owned results. The comparison has an upper bound of eight `tools/call` invocations. Skips and cancelled stages can use fewer calls. The provider gate bounds active location and travel service operations to three across both destinations. The request also retains individual provider and planner deadlines. Set optional `COMPARISON_TIMEOUT_MS` (50–30000 milliseconds) to override the overall deadline, which defaults to `PROVIDER_TIMEOUT_MS`. Disconnection or deadline expiry cancels outstanding work. Returned data can include completed sides or results. MCP errors never trigger duplicate direct-mode calls.

Comparison adds no itinerary, model, fare-search, hotel-search or attraction request to the dated workflow. Both execution modes use the same providers and price evidence. Weather horizons, geocoding ambiguity, transit coverage and local event listings vary. No exchange rates, ticket inventory, booking availability or new provider entitlements are assumed.

## Legacy compatibility

Authenticated `POST /trip/plan-trip` still accepts `destination1` and `destination2` objects containing `name`, `lat` and `lon`, with the existing `travelType`. It retains `plan.introduction`, each destination's attraction list, the `comparison` panel, and the old `recommendation` fields. The additive `scope: "attractions_only"` identifies the response. The adapter uses bounded Places listings and deterministic summaries. Without suitable listings it returns honest empty panels. The retired Gemini 2.0 Flash dependency and its unused prompt have been removed from this path. The comparison UI now sends the dated request to `/trip/compare`.

## Verify offline

From `Server`, run `node --test test/destination-comparison.test.js` on the supported Node 22 runtime. HTTP integration tests call an authenticated local Express application, report the negotiated MCP revision and invoke both private MCP tool sequences using fixture providers. No production database or provider account is needed.
