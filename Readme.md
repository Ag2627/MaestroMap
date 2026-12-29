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
| Nearby places and AI generation | `OPENTRIP_API_KEY` enables OpenTripMap. `GEMINI_API_KEY` with the server Maps key enables AI itinerary and comparison features. |
| Lodging and flight lookups | `AMADEUS_CLIENT_ID` and `AMADEUS_CLIENT_SECRET` enable the Amadeus test API. `TRAVELPAYOUTS_TOKEN` enables the flight lookup endpoint. |
| Google Calendar | `VITE_GOOGLE_CLIENT_ID` is the public Google OAuth web client ID. Enable Calendar and register the frontend origin in Google Cloud. |

Only configure providers for features you plan to use. Vite publishes `VITE_` variables in the browser bundle. Keep backend credentials in the server environment. On Vercel, set backend configuration on the Server project and frontend build variables on the Client project. The Server project still uses `server.js` as its serverless entry point and connects to MongoDB on the first request that needs application readiness.

## Automated checks

Run `npm test` in `Server` and `npm run lint` plus `npm run build` in `Client` after installing dependencies. The server tests use Node's built-in test runner, loopback HTTP, and mocked database or provider calls. They need neither real provider credentials nor a running MongoDB.

## Credential rotation

Revoke or rotate the credentials associated with `AMADEUS_CLIENT_ID`, `AMADEUS_CLIENT_SECRET`, `TRAVELPAYOUTS_TOKEN`, `STAYAPI_KEY`, and `GOOGLE_MAPS_API_KEY` if they were used with the exposed repository or response paths. Rotate any values that were ever committed in `Server/.env`. Update local and deployed configuration with the replacements. Removing values from the current source does not revoke credentials or remove prior commits.

# 🧭 Problem It Solves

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
Allows users to **compare two destinations** based on cost, and popularity.  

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
