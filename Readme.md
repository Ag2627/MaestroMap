# MaestroMap

MaestroMap is a travel planning app with a React and Vite frontend, an Express backend, and MongoDB.

## Local setup

Use Node.js **22 LTS, version 22.12.0 or later within the 22.x line**, and npm. Use MongoDB locally or a MongoDB deployment you can access. Keep the frontend and backend in separate terminals. Run these PowerShell commands from the repository root.

```powershell
if (-not (Test-Path Server/.env)) { Copy-Item Server/.env.example Server/.env }
if (-not (Test-Path Client/.env)) { Copy-Item Client/.env.example Client/.env }
```

Create these files only if you do not already have local configuration. Set `MONGO_URI` to your database connection string and `JWT_SECRET` to a unique, randomly generated signing secret in `Server/.env`. For a default local MongoDB instance, the URI can be `mongodb://127.0.0.1:27017/maestromap`. The server defaults to port `5000`. If you change `PORT`, set `VITE_API_BASE_URL` in `Client/.env` to the matching API origin. Set `FRONTEND_URL` to `http://localhost:5173` for local email verification.

Backend, in the first terminal

```powershell
cd Server
npm ci
npm run dev
```

Frontend, in the second terminal

```powershell
cd Client
npm ci
npm run dev
```

Open `http://localhost:5173`. The local backend waits for MongoDB before opening its port. Use `npm start` in `Server` to run without the development watcher. The backend reads `Server/.env` even when it is launched from another working directory. Restart Vite after changing its environment.

## Configuration and integrations

| Feature | Settings |
|---|---|
| Core backend and sessions | `MONGO_URI` and `JWT_SECRET` are required. `PORT` is optional for local startup. |
| Frontend API | `VITE_API_BASE_URL` defaults to `http://localhost:5000` in development. Set it to the backend origin for a separate production deployment. Use the origin without `/api`. A production deployment that serves the API on the same origin can omit it. |
| Account signup and verification | Gmail SMTP requires `EMAIL_USER`, `EMAIL_PASS`, and `FRONTEND_URL`. `FRONTEND_URL` also adds your frontend origin to the API CORS allowlist. |
| Maps, Routes, and Places | `GOOGLE_MAPS_API_KEY` is the server key for Google Routes and Places. `VITE_GOOGLE_MAPS_API_KEY` is a separate HTTP-referrer-restricted browser key for Maps JavaScript and Places. Google Places photos are served through the API. |
| Weather and events | `OPENWEATHER_API_KEY` enables forecast and geocoding. `TICKETMASTER_API_KEY` enables external event search when geocoding is configured. Events can also be read from MongoDB. |
| Nearby places and AI generation | `OPENTRIP_API_KEY` enables OpenTripMap. `GEMINI_API_KEY` enables AI-assisted itinerary features when allowed by configuration. |
| Lodging and flight lookups | Use supplied lodging costs in the planner. The Amadeus Self-Service endpoints report retirement. Optional cached flight search uses `TRAVELPAYOUTS_TOKEN`. |
| Google Calendar | `VITE_GOOGLE_CLIENT_ID` is the public Google OAuth web client ID. Enable Calendar, register the frontend origin and configure the app-created calendar scope. See [saved trips and Calendar export](docs/trip-persistence-calendar.md). |

Only configure providers for features you plan to use. Vite publishes `VITE_` variables in the browser bundle. Keep backend credentials in the server environment. On Vercel, set backend configuration on the Server project and frontend build variables on the Client project. The Server project still uses `server.js` as its serverless entry point and connects to MongoDB on the first request that needs application readiness.

## Automated checks

Run `npm test` in `Server` and `npm run lint` plus `npm run build` in `Client` after installing dependencies. The server tests use Node's built-in test runner, loopback HTTP, and mocked database or provider calls. They need neither real provider credentials nor a running MongoDB.

## Credential rotation

Revoke or rotate the credentials associated with `AMADEUS_CLIENT_ID`, `AMADEUS_CLIENT_SECRET`, `TRAVELPAYOUTS_TOKEN`, `STAYAPI_KEY`, and `GOOGLE_MAPS_API_KEY` if they were used with the exposed repository or response paths. Rotate any values that were ever committed in `Server/.env`. Update local and deployed configuration with the replacements. Removing values from the current source does not revoke credentials or remove prior commits.

## Phase 01B API protection

Provider-backed requests require an app JWT in `Authorization: Bearer <token>`. The sign-in response format and the seven-day HS256 token format remain compatible with Phase 01A tokens signed by the same key. Trip ownership comes from the signed `userid` claim. Calendar still uses separate Google consent in the browser.

| Method and endpoint | Access | Limit |
|---|---|---|
| `POST /auth/signup`, `POST /auth/signin` | Public | IP and normalized email |
| `GET /auth/verify-email` | Public with a one-time email token | Auth IP |
| `POST /trip/plan`, `/trip/weather`, `/trip/events`, `/trip/find` | Authenticated | Provider budget per user |
| `POST /trip/topplaces`, `/trip/opentripplaces`, `/trip/googleplaces` | Authenticated | Same provider budget |
| `POST /trip/city-code`, `/trip/top-hotel-price-range`, `/trip/plan-trip`, `/trip/test-flight` | Authenticated | Same provider budget |
| `POST /itinerary/generate` | Authenticated | Same provider budget |
| `POST /itinerary/save`, `GET /itinerary/my-trips`, `GET /itinerary/:id`, `DELETE /itinerary/:id` | Authenticated, owner-scoped | Body size and read pagination limits |
| `GET /myApi/events` | Public, read-only | Public IP |
| `GET /trip/place-photo` | Signed photo link without an Authorization header | Photo IP and signed link |
| `POST /myApi/` | Removed, returns `405` | Event ingestion requires direct database authorization |

CORS preflight remains public. Express also serves `HEAD` for the read-only GET routes with the same access checks, except verification explicitly rejects `HEAD`. There is no administrative or internal HTTP route. Use the existing database-authorized ingestion workflow for event records.

### Account transition

Signup returns `202` for both new and existing addresses with the same response message. An unverified account can request a new link by resubmitting its original password to signup. The resend cannot change its name or password. Verification links are one-time and expire after 24 hours by default. MongoDB stores a SHA-256 digest of the random token and an expiry timestamp. Phase 01A plaintext links are invalid under this flow. Verified accounts and saved trips require no migration. If an unverified user no longer knows the original password, use an owner-controlled recovery process that first verifies control of the email address. After rollout, remove the retired `verificationToken` field from old MongoDB documents once rollback to Phase 01A is no longer needed.

### Limits and deployment

All runtime counters use MongoDB fixed windows with atomic updates. Instances sharing the same database and settings share the same counters. `ratebuckets.expiresAt` requires a TTL index with `expireAfterSeconds: 0`. Mongoose creates it with auto-indexing enabled. Provision it before serving traffic if production disables auto-indexing. A storage outage returns `503` for limited endpoints. Fixed windows can allow a burst across a window boundary.

IP policies use the socket peer. The app ignores supplied `X-Forwarded-For` headers. Behind a reverse proxy or Vercel, several visitors may share a peer address and therefore an IP bucket. Keep edge throttling and provider quotas in place and tune public limits based on deployment traffic. User buckets use the verified user ID independent of peer addressing.

| Environment variable | Default |
|---|---:|
| `RATE_LIMIT_WINDOW_SECONDS` | 60 |
| `RATE_LIMIT_AUTH_MAX` | 10 per IP |
| `RATE_LIMIT_ACCOUNT_MAX` | 5 per normalized email |
| `RATE_LIMIT_PROVIDER_MAX` | 30 per user across protected provider routes |
| `RATE_LIMIT_PUBLIC_MAX` | 90 per IP |
| `RATE_LIMIT_PHOTO_MAX` | 90 per IP |
| `RATE_LIMIT_PHOTO_TICKET_MAX` | 12 per signed photo link |
| `PHOTO_TTL_SECONDS` | 300 |
| `EMAIL_VERIFICATION_TTL_SECONDS` | 86400 |
| `PROVIDER_TIMEOUT_MS` | 8000 |

Photo links use the existing JWT secret with a photo-specific signing prefix. They expire independently of app JWTs and can be used by anyone holding the URL until expiry. The proxy accepts only a signed Places photo reference and follows a restricted HTTPS Google image redirect. Refresh the Places results if a link has expired. Rotating `JWT_SECRET` invalidates both sessions and photo links.

### Client contract

- Errors include `success: false`, `code`, `message`, and a legacy `error` string. Rate limits return HTTP `429`, `Retry-After` in seconds, and a `retryAfter` field. Missing provider configuration returns `503`, upstream errors `502`, and upstream timeouts `504`.
- Request bodies are limited to 32 KiB. Travel date windows accept up to 31 inclusive days, itinerary generation accepts one to seven days, and coordinates may be zero. Unsupported fields and invalid values return `400` before a provider call.
- Existing successful trip response fields remain. `/trip/plan` adds `partial` and `tripPlan.agentStatuses`. It fails if all attempted lookups fail. The driving estimate uses the first returned route at the existing rate, and unavailable estimates or flight fares use `null`. Hotel quote requests sample at most 100 properties and mark incomplete coverage with `partial`.
- Event reads default to 50 rows and allow up to 100 via `limit`. The saved trip list accepts `limit` and `offset` and returns up to 100 per page, which the dashboard and My Trips fetch automatically.
- Failed Calendar API calls stop export with an error. Successful inserts before a failure can remain in Google Calendar. Review existing events before retrying, since export still creates events on each run.

## Phase 02 trip contracts

The planner now builds a validated internal trip context and adapts it to the existing dashboard response. [Shared trip context and agent data contracts](docs/trip-context.md) describes the request, result statuses, units, and compatibility boundaries.

## Phase 03 agent services

Weather, Maps and Events use reusable services, and Weather and Ticketmaster share one destination resolution per plan. [Provider service interfaces and limitations](docs/agent-services.md) covers standalone and planning flows, coverage, billing and MCP tool adapters.

## Phase 04 local MCP

Run `npm run mcp:demo` from `Server` to discover and invoke all five travel tools over stdio using offline fixtures. [MCP architecture and setup](docs/mcp-architecture.md) describes independent stdio and authenticated trip planning.

# 🧭 Problem It Solves

## Phase 05 MCP trip planning

Set `TRIP_PLANNER_EXECUTION=mcp` in the backend environment to opt into private MCP tool invocation for authenticated plans. The default is `direct`. Run `node --test test/mcp-planning.test.js` from `Server` to verify the authenticated path offline.

## 🌍 The Real-World Problem

Planning a trip is one of the most **exciting yet exhausting** parts of traveling.  
People often spend **hours jumping between websites**, travel blogs, maps, and review platforms trying to answer questions like:
- Which places are worth visiting?
- What are the nearby attractions, hotels, and restaurants?
- Are the reviews genuine and updated?
- How can I plan everything without missing hidden gems?

[![Screenshot-10.png](https://i.postimg.cc/SN2hMCWx/Screenshot-10.png)](https://postimg.cc/w7pZKtfC)

This scattered information makes **trip planning complicated, time-consuming, and inefficient** — especially for those who want quick, smart, and personalized recommendations.

---

## 💡 The Need for an Intelligent Travel Assistant

Travelers today expect **personalized, AI-driven suggestions** that go beyond static lists or reviews.  
However, most travel platforms still rely on **manual search and filtering**, which:
- Doesn’t understand **user preferences** (budget, mood, interests, etc.)
- Lacks **real-time adaptability** (like events or weather changes)
- Provides **generic suggestions**, not context-aware plans

Hence, there is a strong need for a **smart assistant** that can combine:
- **AI (for personalization and trip logic)**  
- **Google Places API (for real-time verified data)**  
- **Automation (for instant trip creation)**  

---

## 🤖 Our Solution — The AI-Powered Travel Advisor

The **AI Travel Advisor** simplifies trip planning using AI and Google APIs.  
It intelligently recommends **places, routes, events, weather, and cost estimates** — all in one place.

---

## 🧩 Key Features (With Visuals)

### ☀️ Weather Insights
Displays **real-time weather conditions** for any location, helping travelers pack and plan better.  
[![Screenshot-11.png](https://i.postimg.cc/4yvpLmc9/Screenshot-11.png)](https://postimg.cc/w7pZKtfC)

---

### 🎉 Local Events Discovery
Finds **upcoming local events** and activities using public APIs and AI-based categorization.  
[![Screenshot-18.png](https://i.postimg.cc/j2CLN2hF/Screenshot-18.png)](https://postimg.cc/p5bWM24f)

---

### 🗺️ Route Visualization
Shows **optimized travel routes** between destinations with estimated travel time and distance.  
[![Screenshot-20.png](https://i.postimg.cc/KY62Qzxy/Screenshot-20.png)](https://postimg.cc/4KQqxXY8)

---

### 🏨 Top Places, Hotels & Food Recommendations
Provides **personalized recommendations** for must-visit spots, hotels, and restaurants nearby.  
[![Screenshot-12.png](https://i.postimg.cc/tJrFQ8BK/Screenshot-12.png)](https://postimg.cc/QKTFcYGm)

---

### 🤖 AI Trip Planner
Generates a **smart itinerary** automatically — based on time, distance, interests, and preferences.  

[![Screenshot-18.png](https://i.postimg.cc/j2CLN2hF/Screenshot-18.png)](https://postimg.cc/p5bWM24f)

---

### ⚖️ Two Places Comparison
Compares dated weather, one-way routes, party price evidence and relevant local events for two destinations with the same origin and dates. See the [destination comparison contract](docs/destination-comparison.md).

[![Screenshot-17.png](https://i.postimg.cc/zf1bMJJf/Screenshot-17.png)](https://postimg.cc/ZWV5vzvk)

---

### 💰 Route Cost Estimation
Estimates **travel cost** (fuel or public transport) between destinations using map.  

[![Screenshot-19.png](https://i.postimg.cc/2695zmfh/Screenshot-19.png)](https://postimg.cc/LYfSTc58)

---

### 📅 Add Trip to Calendar
Seamlessly **adds planned trips to Google Calendar**, keeping all itineraries organized.  

---

## 🚀 Impact

By combining **AI intelligence** and **real-time data**, this project:
- 🕒 **Saves hours** of manual research  
- 🌐 **Unifies all travel tools** in a single interface  
- 🔒 **Ensures trust and safety** with verified data  
- 🧠 **Provides contextual, personalized suggestions**  
- 📈 **Makes trip planning smarter and effortless**

---

## 🧭 Vision

The **AI Travel Advisor** envisions a future where travelers have a **personal AI companion** that understands their preferences, adapts to real-time changes, and makes travel planning **as easy as chatting with a friend**.

## Phase 06 Budget Agent

Send `budgetOptions` or `totalBudget` to include a budget result in trip planning. The legacy `estimatedCost` stays a transport-only estimate. [Budget Agent contracts and examples](docs/budget-agent.md) explain inputs, fictional comparisons and MCP verification.

## Phase 07 Itinerary Agent

Send `itineraryOptions` with dated planning input for a context-aware itinerary. The default scheduler is deterministic. See [itinerary configuration and evidence limits](docs/itinerary-agent.md) and run `npm run mcp:demo` in `Server` for fictional five-tool results.

## Unified planner

Use the dashboard to plan, save and export a dated trip. See the [unified planner workflow and verification guide](docs/unified-planner.md).

### Zero-cost providers

Set `TRAVEL_PROVIDER_PROFILE=zero_cost` to use Open-Meteo and openrouteservice with MongoDB-backed provider quotas. See the [setup, eligibility and smoke-test guide](docs/zero-cost-providers.md).
