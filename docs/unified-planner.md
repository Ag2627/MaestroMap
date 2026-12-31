# Unified trip planner

## Plan, review and save a trip

Sign in and open **Dashboard > Trip planner**. Enter an origin, destination and inclusive travel dates. Enter the party size when it matters for pricing or room occupancy. The planner accepts typed locations and can use Google Places autocomplete when the existing browser Maps key is configured. Check any supplied destination time zone under **Preferences and destination time zone**. The duration shown in the form counts both travel dates. Accommodation nights count the interval between the dates.

A basic plan gathers weather, route alternatives and local events. It can show the existing distance-based driving estimate, which covers transport only. **Evaluate trip budget (INR)** adds budget analysis. Enter a party budget and any known estimates under **Optional price estimates**. The whole-party or per-traveller fares use the selected one-way or return scope. Driving estimates require fuel price, vehicle mileage and count. Enter known zero tolls as zero. Accommodation rates are per room per night from the start date to checkout on the end date. Enter room count and occupancy, and indicate whether taxes and fees are included. Leave expenses blank when their price is unknown. The planner displays compatible options, known subtotals, complete estimates where supported, and price limitations.

**Create a dated itinerary** adds an evidence-based day-by-day schedule. You can enter places you already want to visit. These are user suggestions and carry no availability claim. The **Itinerary options** controls for additional Places discovery and AI ranking appear when the server reports that the corresponding policies and credentials are configured. Both controls start off. A failed or unavailable capability check leaves them off. The itinerary remains useful with deterministic scheduling and available activities or events. When AI ranking was attempted and could not be used, the result shows the deterministic fallback. A schedule remains tentative, along with opening hours, local transfers, prices and availability where they cannot be confirmed.

Review the available results. Choose **Save trip** to store the exact snapshot. On a save error, the same request key and snapshot are reused for retry. Editing the form clears the previous result and its save action. After saving, open the saved trip from the result or **My Trips**. A saved plan with dated activities can be reviewed for Google Calendar export immediately or from the saved trip. Review dates, zone and reminders, explicitly connect a Google account, verify or create the export calendar, and then export. Existing Calendar events use the same activity IDs on retry. No trip is automatically exported. Older saved itineraries continue to use the legacy detail display and Calendar date selection. See the [persistence and Calendar guide](trip-persistence-calendar.md).

## API and evidence

The dashboard uses `POST /trip/plan?snapshot=1&view=planner` with the existing MaestroMap bearer token. A submission creates one coordinated planning request. Aborting a request cancels the browser connection and permits a new request. Stale responses cannot replace another result. HTTP errors show the server message where available, including retry timing for a rate limit. Planning has no automatic retries. `GET /trip/planner-capabilities` requires authentication and reports only two non-sensitive policy booleans. Checking capabilities does not consume a travel-provider admission slot or contact an external provider.

For illustration, the fixture below describes a two-person trip. It asks for budget advice and a deterministic itinerary without Places discovery. Fields such as `budgetOptions` and `itineraryOptions` are optional. An empty object opts in to the relevant agent. `totalBudget` is sent only when budget evaluation is selected. A typed location has a name with no invented coordinates. Autocomplete may supply numeric coordinates, including zero.

```json
{
  "origin": { "name": "Fixture Origin" },
  "destination": { "name": "Fixture Coast" },
  "startDate": "2030-01-03",
  "endDate": "2030-01-04",
  "travellerCount": 2,
  "currency": "INR",
  "transportModes": ["DRIVE"],
  "timeZone": "Asia/Kolkata",
  "preferences": { "interests": ["museums"] },
  "totalBudget": { "amountMinor": 1200000 },
  "budgetOptions": {
    "journeyDirection": "one_way",
    "transport": [{
      "id": "entered-fare-1",
      "label": "Your fare option 1",
      "mode": "DRIVE",
      "direction": "one_way",
      "departureDate": "2030-01-03",
      "price": { "currency": "INR", "amountMinor": 100000, "scope": "party" }
    }],
    "expenses": [{
      "category": "food",
      "price": { "currency": "INR", "amountMinor": 0, "scope": "party" }
    }]
  },
  "itineraryOptions": {
    "candidates": [{ "id": "your-place-1", "title": "Fictional coastal museum", "kind": "attraction" }]
  }
}
```

Illustrative response excerpt from a completed MCP-mode trip. The actual response also contains the established `tripPlan` summary and validated `snapshot` used to display and save the evidence.

```json
{
  "success": true,
  "planner": {
    "agents": {
      "weather": { "status": "partial", "mcpInvoked": true },
      "maps": { "status": "success", "mcpInvoked": true },
      "events": { "status": "success", "mcpInvoked": true },
      "budget": { "status": "partial", "mcpInvoked": true },
      "itinerary": { "status": "partial", "mcpInvoked": true }
    },
    "execution": {
      "runId": "3106ba78-c2ab-46a5-8c68-e1fd15460046",
      "mode": "mcp",
      "protocolVersion": "2026-07-28",
      "mcpInvocations": 5
    }
  }
}
```

The opt-in planner view reports post-run statuses and bounded browser-only presentation fields. Up to four encoded route previews are returned, within a size cap, and selected routes are mapped with the existing Google Maps library when configured. Each route retains its own metres and seconds. The service fetches Maps for the first supported preference in the submitted order. Flight can be used for a supplied fare without a fabricated route, and transit timing may depend on the provider’s departure defaults. The planner presents event links without query strings or fragments. Route geometry and links remain outside the saved snapshot. If the snapshot cannot be prepared, the dashboard can still show returned travel evidence and any available budget or itinerary in the current response. An all-provider failure keeps its existing HTTP error and can show the available post-run statuses.

Forecasts and climate estimates are separately labelled. Dates without a date-specific forecast are listed. An empty event inventory means the searched listings returned no matches. Failed event discovery is shown as unavailable. Budget totals use integer currency minor units and distinguish unknown amounts from zero. The saved record preserves the collected evidence and its timestamps for later viewing. The itinerary shows the dated activities, travel-departure or arrival evidence when available, reasons for scheduling choices, and limitations.

Planning progress is shown for the overall request. The agent area then reports success, partial, empty, failure, skipped, or not requested from the server. Technical details report MCP only when the server supplied a negotiated version and confirmed tool invocations. There is no live status stream and no execution-mode control in the browser.

## Standalone features

Dashboard links lead to destination comparison, My Trips, weather, routes, events, the cost estimator, the standalone itinerary generator and places and stays. Existing routes remain accessible. Legacy route and transport cost pages can still show road-distance estimates. Their calculations are separate from the integrated party budget and should be interpreted as heuristics.

## Local verification

- **API and protocol.** In `Server` run `npm test`. The backend suite covers the authenticated planner in both execution modes, using real official MCP exchanges and fixture providers. Run `npm run mcp:demo` for the isolated stdio five-tool demonstration.
- **Frontend utilities.** In `Client` run `npm test`. The suite covers request construction, money and dates, API failures and cancellation, agent statuses, and Calendar conversion and idempotency.
- **Browser.** Build `Client` with `VITE_API_BASE_URL`, `VITE_GOOGLE_MAPS_API_KEY` and `VITE_GOOGLE_CLIENT_ID` set to the placeholder `<offline>`. In `Server` set `PLANNER_BROWSER` to the path of an installed Chrome or Edge binary, then run `node test-support/planner-browser.mjs`. The harness serves the bundle and fixtures on loopback, blocks external browser requests and captures desktop and mobile screenshots in `Client/phase10.local` by default. Set `PLANNER_SCREENSHOTS` to choose another output folder.
- **Local MCP planner with configured providers.** Set `TRIP_PLANNER_EXECUTION=mcp` in the server environment, configure the existing local MongoDB, start the API and frontend with the usual development commands, and use a local MaestroMap account. Use the automated fixture integration when avoiding all live calls. The browser has no separate MCP credentials. Deployments can retain their current server execution mode.

The remaining lint diagnostics concern unused bindings in the separate hotel and landing pages, plus Fast Refresh conventions for the existing button, badge and authentication modules. Those modules retain their existing APIs and behaviour. Live model availability, provider coverage, Google OAuth permissions and Google reminder delivery still depend on project configuration and live verification.
