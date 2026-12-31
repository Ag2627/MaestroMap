# Phase 07 Context-Aware Itinerary Agent

The dated planner lives in `Server/agents/ItineraryPlanner.js`. It returns the existing Phase 02 itinerary agent envelope. The authenticated planner adds it to `tripPlan.itinerary` when `itineraryOptions` is present. The standalone route retains its relative itinerary format. Integrated plans can be saved and exported with dated activities through the [unified planner](unified-planner.md).

## Audit and architecture

The old standalone generator received a destination and a day count. Its prompts requested cheap or free attractions and lodging, but Places categories, ratings and price levels could not establish those claims. The updated standalone adapter uses bounded Places results and one Gemini ranking, resolves returned IDs into its existing day-numbered output, and keeps the visit, lodging, meal and evening fields. Calendar still maps the user's chosen dates to its existing coarse blocks. The standalone route has no dates to ground weather, events or reservations.

The dated planner consumes validated Weather, Maps, Events and Budget results from one shared run. The private MCP binding supplies previous agent results. Public tool inputs accept dates, preferences and caller candidates. They cannot supply trusted forecasts, Maps results, budget quotes or event listings. The independent demo server uses explicitly fictional evidence.

## Deterministic rules

1. Enumerate exactly the inclusive dates, up to 31 days. Convert actual instants into the requested IANA destination timezone. With no timezone, retain provider local event times where known and leave timestamp-dependent travel cutoffs uncertain.
2. Prefer the Budget transport option when it identifies a route. Otherwise use the first Maps alternative when no specific transport has been selected. Derive an estimated arrival from a supplied outbound departure and usable one-way duration. Caller-supplied arrival has its own label. Unknown arrival or return cutoffs reserve the affected day for travel. A priced return journey does not establish an actual return departure.
3. Schedule timed listings first. Skip overlaps and untimed listings and expose a reason. A listing with a known start and unknown end blocks later visits that day. Known cross-midnight intervals can block the following day without duplicating the listing.
4. Fill fixed flexible windows with matching activity dates, caller windows, stated durations and preferences. The default is three activities per day including events. Caller options can lower or raise the cap within the maximum of four. Forecast rain gives indoor candidates priority and can move an undated outdoor visit to a clearer forecast date. Historical averages do not drive rain scheduling.
5. Validate contiguous dates, day numbers, unique references and time-window overlap. Leave a date empty when there is insufficient evidence or time. Suggested windows are neither reservations nor confirmation of opening hours, local transfers or feasibility.

The scheduler iterates a bounded catalogue and event list. It accepts up to 16 caller candidates and 24 discovered candidates. Itinerary options are limited to 10 KiB before MCP transport. At most 50 event rows can be considered.

## Candidates and price evidence

The existing Google Nearby Search helper can find tourist attractions, museums, meals and lodging. Each missing group uses at most one lookup. The integrated planner calls it only when the request sets `discoverPlaces: true` and `ITINERARY_PLACES_DISCOVERY=enabled` in server configuration. A supplied category can suppress equivalent discovery. A Budget lodging choice suppresses lodging discovery. Places are deduplicated by stable provider ID, and caller IDs use a separate namespace. Results retain source and evidence class. Price levels and nearby results supply neither actual prices nor future opening hours. No Places Details or local routing calls are added.

The selected Budget candidate supplies the existing known subtotal and accommodation option. Matching event admission evidence is counted once. A category-level budget does not establish that a newly selected activity is included. Explicit caller prices are added only if they match the budget currency and can be expressed for the whole party. Known additions that exceed the budget lower bound remain unscheduled. Incomplete costs, unpriced visits and insufficient activity evidence prevent a positive feasibility claim. An existing known subtotal above budget remains visible.

## Gemini configuration

Integrated planning is deterministic by default. AI assistance needs both `aiAssisted: true` in the request and `ITINERARY_AI_MODE=assisted` on the server. The existing standalone route uses one Gemini call. Both use the shared JSON adapter and `GEMINI_API_KEY`.

Set `ITINERARY_GEMINI_MODEL` to a supported model. The default stable `gemini-3.1-flash-lite` supports structured output, and Google lists standard input and output on its free tier. Check the model's current availability, project and region eligibility, quota and billing settings before using a real key. Gemini 2.0 Flash shut down on June 1, 2026. Destination comparison is deterministic and does not require a Gemini model. [Model capabilities and pricing](https://aistudio.google.com/docs/models/gemini-3.1-flash-lite), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [deprecations](https://ai.google.dev/gemini-api/docs/deprecations).

The Gemini Developer API request sets `application/json`, `responseJsonSchema`, one response candidate and up to 2,048 output tokens. The server bounds input and output bytes and passes a sub-deadline and cancellation signal. Each assist makes one request with no retry. Its input uses opaque candidate IDs, category and setting, interest-match counts, weather classifications and scheduling windows. It omits provider text, names, authentication secrets and user identity. The model can rank IDs by date. The schema has no fields for generated prices, times, names or explanations. Joi and the scheduler reject unknown IDs, malformed output, invalid dates and inadmissible assignments. Failed ranking uses deterministic fallback and records that choice. [Structured output guide](https://ai.google.dev/gemini-api/docs/structured-output), [GenerateContent API](https://ai.google.dev/api/generate-content).

## Execution and examples

`POST /trip/plan` retains JWT admission, rate limiting and the overall planning deadline. Weather, Maps and Events finish before Budget when budget input is supplied. The planner can then collect candidates and calls the same itinerary service directly or via the official MCP `generate_itinerary` tool. The private run permits at most five distinct tool calls, with the existing three-call concurrency limit. An itinerary failure leaves validated travel results intact. A basic summary request starts neither candidate discovery nor AI ranking.

An illustrative request can use `itineraryOptions: { journey: { outboundDepartureAt: "2030-01-03T08:00:00.000Z" }, candidates: [{ id: "museum", title: "Fixture museum", kind: "attraction", setting: "indoor" }] }` with destination, trip dates and timezone. The tool accepts the same dated options and currency. Results include dated activities, references, local time windows, transport and accommodation evidence, budget coverage, decisions, warnings and unscheduled IDs.

In the fictional stdio demo, a three-hour route gives an estimated 11:00 arrival. Rain favours the museum on January 3, the 16:00 concert keeps its listed window, and the outdoor garden moves to January 4. A ₹2,000 workshop exceeds the remaining amount under a ₹5,000 limit and a ₹3,300 known subtotal. A climate average alone would not move the garden. Run `npm run mcp:demo` from `Server` to see the actual five-tool exchange.

Future data can support verified opening hours, local transfer evidence, destination-aware return timing and live booking availability. Durable resumable workflows with long-running dependencies could justify revisiting an orchestration framework. The current chain uses the existing request-scoped execution.
