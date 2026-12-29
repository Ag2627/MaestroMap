# MaestroMap MCP architecture

MaestroMap exposes its existing travel lookups through MCP so a host can discover and invoke them without importing Express controllers or knowing provider-specific APIs. The authenticated `POST /trip/plan` endpoint can use the private in-process MCP transport. Direct service execution is the default and the explicit rollback option. An independent stdio server serves local integrations and the offline demonstration.

## Components and versions

| Component | Role |
|---|---|
| Host | Owns the overall user interaction, tool policy and lifecycle. The demo is a host that invokes five fixed tools. The authenticated planner is a host when MCP mode is enabled. |
| Client | `Server/mcp/client.js` owns one MCP connection, discovers tools, invokes them, validates results and closes the connection. |
| Server | `createTravelServer` in `Server/mcp/server.js` registers five tools using the official SDK. Importing the factory creates neither a connection nor any provider activity. |
| Tools | `get_weather`, `get_routes`, and `get_events` delegate to the travel services. `optimise_budget` returns a deterministic Budget Agent result. |
| Transport | Independent hosts use the stdio entry point. The trip planner uses the SDK's Streamable HTTP transport with an injected in-process fetch. |

Node.js 22 runs the existing JavaScript ES modules. `@modelcontextprotocol/server` and `@modelcontextprotocol/client` are pinned to `2.6.0`. The SDK uses Standard Schema for tools. Joi `18.3.2` publishes Standard JSON Schema from the same source validators the application already uses. The boundary derives its discovery schemas from those Joi definitions. Real calendar dates, date ordering, conditional result fields and other domain invariants still execute in Joi. [Official SDK repository](https://github.com/modelcontextprotocol/typescript-sdk), [SDK v2 documentation](https://ts.sdk.modelcontextprotocol.io/v2/), [Joi API](https://joi.dev/api/18.x.x).

## Independent stdio connection

1. The host starts the Node process through the SDK's `StdioClientTransport`. The app client uses the SDK's automatic negotiation. The SDK may launch a short-lived probe process during negotiation.
2. The current SDKs negotiate revision `2026-07-28` using `server/discover`. That revision carries the protocol version and applicable metadata on requests. With a compatible legacy client the stdio server supports the legacy `initialize` exchange. Both flows are covered by tests.
3. The host calls `tools/list` to read names, descriptions and JSON Schemas. It calls `tools/call` with a tool name and arguments. SDK validation uses Joi on the server before provider work. The server validates the domain result before sending it, and the client validates it again after receiving it.
4. The result has `structuredContent` and a serialized JSON text block for hosts that consume text. A canonical `failure` or `skipped` result sets `isError`. A valid empty result retains an empty collection and a reason. Partial results retain usable data and limitations. The SDK returns invalid tool arguments as a tool error before invocation and unknown tool names as protocol errors.
5. The client closes the child connection. Stdin EOF or explicit shutdown tears down the local server and its active requests.

[Protocol lifecycle](https://modelcontextprotocol.io/specification/2026-07-28/basic/lifecycle), [MCP tool results](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), [SDK client guide](https://ts.sdk.modelcontextprotocol.io/v2/get-started/first-client.html).

## Tool contracts

A location is a name string or `{ name, coordinates? }`. A coordinate pair uses numeric `latitude` and `longitude`, and zero is valid. Supplying coordinates avoids geocoding in Weather and Events. Address-based Maps continues to resolve its waypoints through Google Routes. The schemas reject unknown fields.

| Tool | Arguments | Structured result |
|---|---|---|
| `get_weather` | `destination`, `startDate`, `endDate`, optional IANA `timeZone` | `weather` result with dated Celsius readings, forecast timestamps or climate-month estimates, missing dates and source information. |
| `get_routes` | `origin`, `destination`, optional `transportMode`. Modes are `DRIVE`, `BICYCLE`, `WALK`, `TWO_WHEELER` and `TRANSIT`. Default is `DRIVE`. | `maps` result with independent alternatives, stable identifiers, numeric metres and seconds, encoded geometry when available, and mode limitations. |
| `get_events` | `destination`, `startDate`, `endDate`, optional IANA `timeZone` | `events` result with overlapping event dates, available venue details, provenance and a status that distinguishes empty results from failures. |
| `generate_itinerary` | Destination, dates, timezone and itinerary options | Grounded dated suggestions, references, sources and limitations. |
| `optimise_budget` | Canonical dates, traveller count, currency, preferred modes and optional budget and cost assumptions | Bounded transport and lodging comparisons with party totals, coverage, evidence and a recommendation when comparable. |

The dated tools accept real inclusive `YYYY-MM-DD` dates for up to 31 days. No provider URL, credential, executable or general-purpose query arguments are accepted. Provider geographic and data quality limits are described in [Phase 03 service documentation](agent-services.md).

**Illustrative fixture request and output excerpt.**

```json
{
  "destination": { "name": "Fixture City", "coordinates": { "latitude": 0, "longitude": 0 } },
  "startDate": "2030-01-03", "endDate": "2030-01-04", "timeZone": "UTC"
}
```

```json
{
  "agent": "weather", "status": "partial",
  "data": {
    "days": [{ "date": "2030-01-03", "kind": "forecast", "temperatureMinC": 10, "temperatureMaxC": 20 }],
    "missingDates": ["2030-01-04"]
  },
  "warnings": ["Offline fixture data. No live provider was queried."]
}
```

## Run the independent server locally

Run `npm ci` in `Server` when dependencies are absent, then use Node.js 22 to run `npm run mcp:demo`. The demo launches the fixture server, reports its negotiated revision and schemas, calls every tool and rejects a reversed date range. Fixtures replace provider I/O with deterministic data and are labelled throughout. The demo needs no credentials or database.

An independent MCP host can set its stdio command to `node` and its arguments to `["/absolute/path/to/Server/mcp/stdio.js", "--fixtures"]`. Set the absolute path for the local repository. Use the Node command directly so npm banners stay off the protocol channel. For a manual startup check, run `node mcp/stdio.js --fixtures` from `Server`. With no host connected it waits on stdin.

Provider access requires explicit `--live`. Provide only the applicable `OPENWEATHER_API_KEY`, `GOOGLE_MAPS_API_KEY`, and `TICKETMASTER_API_KEY`, and optionally `PROVIDER_TIMEOUT_MS` through the host environment. The stdio entry skips automatic loading of Express's `.env`. Name-only Ticketmaster searches also need OpenWeather geocoding. Provider requests can consume account quotas or generate charges. The independent stdio Events tool uses Ticketmaster alone and has no MongoDB connection. The authenticated planner and standalone Express Events retain their MongoDB fallback. Live credentials and provider access require their own verification.

## Authenticated trip planning

1. Express validates the JWT and applies the existing per-user MongoDB-backed provider rate limit. The planner receives the authenticated user identifier and the validated request.
2. The planner initializes the existing trip context and starts one overall deadline using `PROVIDER_TIMEOUT_MS`. The server setting selects a direct executor or a private MCP executor. Mode selection is outside the request schema.
3. MCP mode creates one SDK `createMcpHandler` and one `StreamableHTTPClientTransport` per plan. Its fetch callback only accepts the fixed `https://maestromap-mcp.invalid/mcp` destination and hands SDK requests directly to the handler. No network listener, outbound HTTP connection, session store or child process is used by the planner.
4. The official client negotiates revision `2026-07-28` via `server/discover` and verifies the approved tool names and object schemas with `tools/list`. The handler serves modern per-request MCP messages. A separate SDK server instance handles each protocol request, so the admitted run keeps its tool budget in a shared closure.
5. Maps starts with the validated addresses or coordinates. One shared lookup supplies destination coordinates to Weather and configured Ticketmaster. Independent MongoDB-only event lookup can start alongside Maps and resolution. A supplied point avoids a geocoding request. A missing origin or unsupported routing intent causes a route skip before any MCP Maps invocation.
6. The SDK invokes applicable tools using `tools/call`. The tool inputs carry the relevant locations, dates or routing mode. A run-local service binding preserves geocoding provenance and lets Events use the existing internal MongoDB fallback. The handler reuses the existing services and Joi validation.
7. The planner incorporates each validated result, retains useful independent results and projects the existing HTTP response body. All failed lookups still produce the existing aggregate failure. A successfully empty provider remains a valid result. Connection, catalogue, or tool failures never trigger direct execution as a retry.
   When requested, the planner also passes the budget request through `optimise_budget` after applying the validated Maps result. Its price result is additive and a budget error leaves travel data intact.
8. The planner closes the client and handler. The total deadline and a disconnected HTTP client abort outstanding MCP and provider work. Independent results already received stay available in a partial plan when the HTTP client is still connected.

[Official SDK in-process transport example](https://ts.sdk.modelcontextprotocol.io/v2/testing), [SDK session and scaling behavior](https://ts.sdk.modelcontextprotocol.io/v2/serving/sessions-state-scaling).

## Enable MCP planning locally

Use Node.js 22 and the normal local server configuration in `Server/.env`. For a real local Express run, set `TRIP_PLANNER_EXECUTION=mcp` in that file or set it in the shell before running `npm start`. The local backend still needs its configured development MongoDB, JWT settings, and the applicable provider keys. Use a signed-in account to call `POST /trip/plan`. This path can consume provider quota.

For an offline test, run `node --test test/mcp-planning.test.js` from `Server`. The integration tests use real authenticated HTTP requests and real in-process SDK exchanges with mocked provider and database data. `npm run mcp:demo` still tests independent stdio. Set `TRIP_PLANNER_EXECUTION=direct` or remove the setting and restart to roll back explicitly.

## Trust boundaries, limits and observability

- The public API admits a user once. Its existing JWT and shared rate-limit bucket govern the request before planning. The private client is scoped to that admitted run. The user identifier stays in the trusted server call. Tool envelopes carry no JWT, database URI, user ID, or unrelated trip preferences.
- The private handler uses a 16 KiB body bound. One run can dispatch each approved tool at most once, with a total cap of five calls and three simultaneous provider executions. The Budget and Itinerary stages run downstream of the travel calls. Each service keeps its own provider limits. The planning deadline includes discovery and geocoding. Cancellation is forwarded promptly and cannot undo work an upstream provider already accepted.
- Independent stdio trusts its explicitly chosen launcher. It keeps its own transport, environment allowlist and limits, including 100 calls over the connection lifetime and up to four concurrent invocations. No browser route reaches either MCP interface.
- The in-memory `execution` trace includes the context run ID, selected mode, negotiated revision, discovery status, discovered and dispatched tools, overall data availability, and a bounded entry per intended tool. Each entry records UTC start and completion, duration in milliseconds, result status, whether an MCP call was dispatched and a safe reason code when present. It excludes arguments, user identity, provider data and credentials. It is not persisted or logged by default.
- HTTP response bodies retain the existing schema. Bounded diagnostic headers expose `X-Trip-Execution-Mode`, `X-Trip-Run-Id`, `X-Trip-Mcp-Invocations`, `X-Trip-Mcp-Protocol` when negotiated, and `X-Trip-Data-Availability`. The availability header distinguishes usable data, successful empty lookups, and runs with no usable provider result. The invocation count records actual `tools/call` dispatches, including a dispatched call that ends in a tool error.

The existing serverless export was exercised locally with authenticated requests and mocked database and provider dependencies on Node.js 22. Cloud resource limits, cold starts, and deployed configuration still require verification. Direct execution stays the initial deployment default. Any future remote transport requires its own identity, authentication, authorization, quota and network boundary design.

## Budget and the future Itinerary stage

```mermaid
flowchart LR
  Request["Canonical trip request"] --> Location["Shared destination"]
  Location --> Weather
  Location --> Events
  Request --> Maps
  Request --> Budget["Budget Agent"]
  Maps --> Budget
  Evidence["Accommodation options and price evidence"] --> Budget
  Weather --> Itinerary["Future Itinerary Agent"]
  Events --> Itinerary
  Maps --> Itinerary
  Budget --> Itinerary
  Places["Attractions and accommodation choices"] --> Itinerary
```

The Budget stage consumes validated trip preferences, route alternatives and explicit price evidence. The private planner invokes it after incorporating the travel results when `budgetOptions` or `totalBudget` is present. The independent stdio tool accepts caller-provided prices. See [Budget Agent contracts](budget-agent.md) for pricing rules. The Itinerary stage can use dated forecasts and events, travel timing, budget constraints, attractions and accommodation choices when those inputs are available. The planning context provides the handoff. MCP discovery lists the five implemented tools. The [Itinerary Agent](itinerary-agent.md) runs when itinerary options are supplied.
