# Zero-cost provider profile

MaestroMap's zero-cost profile targets a non-commercial portfolio deployment. It keeps the authenticated planner, comparison, saved trips and both direct and MCP execution. The legacy profile remains the default for existing deployments. Enabling the profile is a server configuration choice.

## Provider decisions

| Integration | Zero-cost behaviour | Limits and evidence |
| --- | --- | --- |
| Weather and city geocoding | Open-Meteo forecast and Open-Meteo/GeoNames geocoding. No API key for the eligible public service. | Destination-local daily temperatures and weather codes for available dates within the forecast horizon of up to 16 days. No seasonal extrapolation. The hosted service can throttle shared serverless IPs below its advertised limits. |
| Routing | openrouteservice Standard key, using the current HeiGIT Directions endpoint. | Driving, walking and cycling where the OpenStreetMap network supports them. Estimates use the available network and modelled speeds. Public transport, traffic, live journey times and fares are unavailable. The adapter requests up to two alternatives only on short drives (under 50 km straight-line separation) to leave headroom under the hosted 100 km limit. A large detour may still exceed the limit. |
| Events | Optional Ticketmaster Discovery, with the existing MongoDB inventory fallback. | Successful empty searches and provider failures remain distinguishable. A known ambiguous destination stops lookup. With unresolved coordinates, the local fallback requires a qualified city name and checks recorded qualifiers. Add only legitimately sourced local inventory. Ticketmaster coverage varies by destination, including in India. |
| Places | Optional OpenTripMap key. Enable integrated discovery explicitly. | Integrated plans use a bounded radius search. Standalone searches may enrich four listings, two at a time, through separate quota admission. Ratings, prices, opening times and bookability are not inferred. Zero-cost responses omit third-party preview images. |
| Travel and accommodation prices | Budget estimates from dated user evidence and explicit fuel, mileage, toll and journey assumptions against actual route distances. | Unknown prices stay unknown. Travelpayouts prices from its standalone adapter are labelled cached search data. They never enter the Budget Agent as live quotes. Amadeus Self-Service routes return a clear retired-provider response. No automatic provider replacements or booking integrations. |
| Gemini | Deterministic by default. Optional one-call assistance with explicit user request and server opt-in. | Only use a key from an eligible unbilled project. Confirm the configured model remains available in that project and region under the current free-tier terms. Local caps do not guarantee Gemini eligibility. The integrated planner remains useful when AI is disabled. |
| Google Maps browser, Calendar and email | Leave the browser Maps key blank in a strict zero-cost setup. OAuth Calendar and Gmail verification retain their existing explicit configuration. | No backend quota can cover Maps JS calls or browser-to-Google Calendar calls. Calendar uses explicit export and its existing retry-safe identity. Gmail SMTP has a separate shared cap with the existing account-enumeration protections. |

Google Routes and Places remain available in the legacy profile for authorized deployments. Their free usage allowances can sit on top of a billable project. Restrict any deliberately enabled Maps browser key by referrer and API and set Google-side quotas. A Cloud budget alert alone cannot prevent extra charges. Do not use a shared Demo key as a production credential.

Official references checked 30 December 2026: [Open-Meteo terms](https://open-meteo.com/en/terms), [forecast and geocoding](https://open-meteo.com/en/docs), [data license](https://open-meteo.com/en/license), [HeiGIT API host change](https://ask.openrouteservice.org/t/url-api-openrouteservice-org-removed/8189), [routing restrictions](https://giscience.github.io/openrouteservice/hosted-api-restrictions), [HeiGIT account and plans](https://account.heigit.org/), [Ticketmaster Discovery](https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/), [Ticketmaster terms](https://developer.ticketmaster.com/support/terms-of-use/), [OpenTripMap access](https://dev.opentripmap.org/), [Travelpayouts flight data](https://support.travelpayouts.com/hc/en-us/articles/203956163-Data-API), [Amadeus retirement](https://developers.amadeus.com/), [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing), [Maps usage and billing](https://developers.google.com/maps/billing-and-pricing/overview), [Routes retention policies](https://developers.google.com/maps/documentation/routes/policies) and [Calendar authorization](https://developers.google.com/workspace/calendar/api/auth).

## Get the eligible credentials

- In [HeiGIT Account](https://account.heigit.org/) create or select a Standard entitlement and generate a server-side Directions key. Confirm the current limits in that account. Leave this integration unset if the owner cannot obtain an eligible key.
- Optionally use the developer portal for a [Ticketmaster Discovery](https://developer.ticketmaster.com/) key and the [OpenTripMap developer portal](https://dev.opentripmap.org/) for non-commercial developer access. The standalone itinerary supports a typed city with this profile and key. Confirm per-key caps and acceptable use before enabling either.
- Keep Gemini deterministic unless the owner elects to use an eligible unbilled [Google AI Studio project](https://aistudio.google.com/). For Calendar, use the separate browser OAuth web client, the appropriate authorized origin and consent-screen test users if applicable. See [Calendar setup](trip-persistence-calendar.md).
- For new accounts, configure a Gmail account and an eligible [app password](https://support.google.com/accounts/answer/185833). Keep the existing login/verification workflow. Signup uses the existing generic response even when email delivery cannot proceed.

## Local startup

Use Node.js 22.12 or later in the Node 22 line, npm, and local MongoDB 5+ (the quota pipeline uses server-clock date operators). Run the following in PowerShell from the repository root. Keep existing local files if they exist.

1. In a separate terminal, start an isolated local MongoDB instance.

   ~~~powershell
   $maestroData = Join-Path $env:LOCALAPPDATA 'MaestroMap\mongo-zero-cost'
   New-Item -ItemType Directory -Force -Path $maestroData | Out-Null
   mongod --dbpath $maestroData --bind_ip 127.0.0.1 --port 27018
   ~~~

2. Copy local examples if absent, then edit the ignored env files.

   ~~~powershell
   if (!(Test-Path Server/.env)) { Copy-Item Server/.env.example Server/.env }
   if (!(Test-Path Client/.env.local)) { Copy-Item Client/.env.example Client/.env.local }
   ~~~

   Set in Server/.env:

   ~~~dotenv
   MONGO_URI=mongodb://127.0.0.1:27018/maestromap_zero_cost
   JWT_SECRET=<new-long-random-signing-secret>
   FRONTEND_URL=http://localhost:5173
   PORT=5000
   TRAVEL_PROVIDER_PROFILE=zero_cost
   TRIP_PLANNER_EXECUTION=mcp
   ORS_API_KEY=<owner-standard-directions-key>
   ITINERARY_AI_MODE=deterministic
   ITINERARY_PLACES_DISCOVERY=disabled
   ~~~

   Use a new non-production JWT secret. The ORS key is required for routes but not for startup. Add EMAIL_USER and EMAIL_PASS to create and verify a new local account. Leave Google Routes and Places settings out of this profile. Set VITE_API_BASE_URL=http://localhost:5000 in Client/.env.local. Leave VITE_GOOGLE_MAPS_API_KEY empty for typed locations and numeric route results. Leave VITE_GOOGLE_CLIENT_ID empty unless testing Calendar.

3. In separate terminals start the two packages. Install from their lockfiles if dependencies are missing.

   ~~~powershell
   Set-Location Server
   npm.cmd ci
   npm.cmd start
   ~~~

   ~~~powershell
   Set-Location Client
   npm.cmd ci
   npm.cmd run dev -- --host localhost
   ~~~

4. Sign in at http://localhost:5173 and use qualified names such as “Mumbai, Maharashtra, IN”, or coordinates where the form supports them. Set TRIP_PLANNER_EXECUTION=direct and restart the backend to switch execution mode. To run the independent offline five-tool demo, run npm.cmd run mcp:demo in Server. It does not load local provider credentials or use MongoDB. For independent live stdio, launch node --env-file=.env mcp/stdio.js --live from Server using a dedicated local env file stripped to the settings it needs. It requires access to the same quota database as every other process using that provider key. Do not add debug output to MCP stdout.

## Configuration and data handling

TRAVEL_PROVIDER_PROFILE accepts legacy (default) or zero_cost. In legacy, WEATHER_PROVIDER can select open_weather or open_meteo, GEOCODING_PROVIDER can select either, and ROUTING_PROVIDER can select google or openrouteservice. In zero_cost weather is Open-Meteo and routes are openrouteservice. An explicitly selected OpenWeather geocoder can use a suitable free geocoding credential without enabling paid OpenWeather weather products. ORS_API_KEY is server-only.

PROVIDER_LIMITS optionally accepts a JSON object with an entry per upstream scope and [per minute, per UTC day, concurrency] as its value. For example, {"openrouteservice":[10,250,2],"gemini":[1,5,1]}. Omit unused overrides to retain defaults. The zero-cost profile, individual new provider opt-ins, and independent live MCP enable shared admission by default. A legacy process with legacy adapters can enable the same admission with PROVIDER_LIMITS={}. Configure every process using the same key consistently.

| Scope | Default minute / day / concurrency |
| --- | --- |
| open_meteo (forecast and geocoding combined) | 30 / 1000 / 4 |
| openrouteservice | 20 / 500 / 3 |
| open_weather | 20 / 500 / 4 |
| ticketmaster | 30 / 500 / 2 |
| opentripmap / opentripmap_detail | 35 / 750 / 3 and 20 / 250 / 2 |
| travelpayouts | 10 / 200 / 2 |
| gemini / email | 5 / 50 / 2 each |
| google_routes / google_places / google_photos (legacy) | 15 / 300 / 3 each; photos 12 / 150 / 3 |

Ticketmaster additionally admits at most two calls in an aligned second. OpenTripMap radius and enrichment admit up to five each per aligned second. Configure the caps below provider quotas and allow headroom for other projects, window boundaries and provider counting differences. The server atomically admits a provider request using the MongoDB clock, counts attempted upstream calls, and holds a shared expiring concurrency lease while the call runs. Aborted or completed calls release leases. A database admission error prevents the upstream call. Quota exhaustion returns a safe signal, and the planner retains other independent results. A comparison uses weighted user admission and counts actual upstream calls separately. Identical simultaneous Open-Meteo GETs in one process share a request. Completed responses are not cached. Processes using different databases, external callers sharing the key, browser calls and account-level restrictions still require owner-side controls.

Open-Meteo weather and GeoNames geocoding retain provenance (CC BY 4.0). ORS estimates retain HeiGIT and OpenStreetMap attribution and are subject to the provider's terms and applicable share-alike terms. New saved snapshots omit raw route geometry and Google Routes alternatives. Ticketmaster and provider-sourced Google Places/OpenTripMap itinerary listings are shown during planning but omitted from new snapshots and excluded from Calendar export. Saved versions are read without replanning or migrating their content. The app validates client-submitted snapshots but cannot verify what a user manually copies into a user-authored input. Review terms before enabling additional retention, public redistribution, pictures, or export of provider-specific content.

## Bounded later live smoke test

1. Use a new isolated local database, one authorized test user, the zero-cost profile and at most one Standard Directions key. Leave Gemini, browser Maps and OpenTripMap disabled initially. Sign in, then plan Mumbai to Pune for dates within seven days. Check timezone, attribution, distinct routes, one geo lookup per needed city and the actual provider counters. Repeat once through the other execution mode.
2. Submit one trip several months ahead and select transit. Check that the forecast and transit remain unavailable and that independent results can still be used. Enter one explicitly user-supplied fare and verify that unrelated expenses stay unknown.
3. Compare two different destinations once from a shared origin. Check two-unit user admission, shared origin resolution and separate evidence. Temporarily set a provider limit of one minute request in the isolated database if needed to exercise safe quota failure. Do not loop or automatically retry.
4. Save and reopen one planned itinerary. Confirm no additional provider calls and check what survived snapshot retention. For Calendar, export a small eligible saved itinerary to a test calendar, repeat once, and check existing event outcomes. One optional SMTP verification message, one Ticketmaster search or one OpenTripMap search can be tested separately after the owner verifies eligible access.

If a product offers only a billing-enabled allowance, stay with the disabled setting. The offline tests use fixtures and isolated storage. Account eligibility, actual geographic coverage, egress behaviour, and real quotas must be verified separately before deploying the profile.
