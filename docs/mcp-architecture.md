# Phase 04 Model Context Protocol integration

MaestroMap exposes its existing travel lookups through MCP so a host can discover and invoke them without importing Express controllers or knowing provider-specific APIs. Phase 04 runs alongside the website. The existing `POST /trip/plan` workflow still calls the Phase 03 services directly.

## Components and versions

| Component | Role |
|---|---|
| Host | Owns the overall user interaction, tool policy and lifecycle. The demo is a host that invokes three fixed tools. A later planner can be another host. |
| Client | `Server/mcp/client.js` owns one MCP connection, discovers tools, invokes them, validates results and closes the connection. |
| Server | `createTravelServer` in `Server/mcp/server.js` registers three tools using the official SDK. Importing the factory creates neither a connection nor any provider activity. |
| Tools | `get_weather`, `get_routes`, and `get_events` delegate to the existing Weather, Maps and Events services. Each returns the matching Phase 02 agent result. |
| Transport | `Server/mcp/stdio.js` serves MCP over the child process's stdin and stdout. The app server and Vercel entry point operate separately. |

Node.js 22 runs the existing JavaScript ES modules. `@modelcontextprotocol/server` and `@modelcontextprotocol/client` are pinned to `2.6.0`. The SDK uses Standard Schema for tools. Joi `18.3.2` publishes Standard JSON Schema from the same source validators the application already uses. The boundary derives its discovery schemas from those Joi definitions. Real calendar dates, date ordering, conditional result fields and other domain invariants still execute in Joi. [Official SDK repository](https://github.com/modelcontextprotocol/typescript-sdk), [SDK v2 documentation](https://ts.sdk.modelcontextprotocol.io/v2/), [Joi API](https://joi.dev/api/18.x.x).

## Connection and invocation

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

Both dated tools accept real inclusive `YYYY-MM-DD` dates for up to 31 days. No provider URL, credential, executable or general-purpose query arguments are accepted. Provider geographic and data quality limits are described in [Phase 03 service documentation](agent-services.md).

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

## Run locally

Run `npm ci` in `Server` when dependencies are absent, then use Node.js 22 to run `npm run mcp:demo`. The demo launches the fixture server, reports its negotiated revision and schemas, calls every tool and rejects a reversed date range. Fixtures replace provider I/O with deterministic data and are labelled throughout. The demo needs no credentials or database.

An independent MCP host can set its stdio command to `node` and its arguments to `["/absolute/path/to/Server/mcp/stdio.js", "--fixtures"]`. Set the absolute path for the local repository. Use the Node command directly so npm banners stay off the protocol channel. For a manual startup check, run `node mcp/stdio.js --fixtures` from `Server`. With no host connected it waits on stdin.

Provider access requires explicit `--live`. Provide only the applicable `OPENWEATHER_API_KEY`, `GOOGLE_MAPS_API_KEY`, and `TICKETMASTER_API_KEY`, and optionally `PROVIDER_TIMEOUT_MS` through the host environment. The stdio entry skips automatic loading of Express's `.env`. Name-only Ticketmaster searches also need OpenWeather geocoding. Provider requests can consume account quotas or generate charges. The default MCP Events service uses Ticketmaster alone. It has no MongoDB connection or write permissions. The existing Express Events and planning flows retain their MongoDB fallback. Live credentials and provider access require their own verification.

## Local trust boundary and Phase 05

The stdio connection trusts the local process that launches it. The reusable launcher forwards only allowlisted provider settings in live mode, in addition to the SDK's baseline system environment. It forwards no explicit app settings in fixture mode. The SDK writes protocol frames to stdout. Diagnostics use stderr and omit raw provider errors and configuration values.

The stdio server limits the input buffer to 16 KiB and caps serialized tool responses at 960 KiB. It admits at most four simultaneous provider invocations and 100 admitted calls over each connection's lifetime. The client uses bounded request deadlines and passes cancellation through the SDK to each provider service. The server also enforces the existing provider deadline. Local connection limits supplement resource management for this feature. Express JWT checks and MongoDB rate limits still apply on the existing HTTP routes.

Phase 05 can place this client behind the authenticated planner and map the validated trip context to each tool call. Resolve shared destinations once, supply the point to both dependent tools, and apply the planner's total deadline. Preserve partial results and enforce per-user, per-run, and provider quotas before invocation. A production transport requires a deployment that supports its lifecycle, service authentication and authorisation, network isolation, least-privilege provider and database credentials, and bounded connection pools. Use scoped read-only database access if the production Events service needs the local inventory. Avoid launching long-lived stdio children within Vercel request handlers.

MCP standardizes the tool boundary. The orchestrator is responsible for dependencies, scheduling, shared state, failure policy and response composition. Choose the production transport after evaluating those operational requirements.
