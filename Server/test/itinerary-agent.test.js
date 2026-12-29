import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { getBudget } from "../agents/Budget.js";
import { getItinerary } from "../agents/ItineraryPlanner.js";
import { validateAgentResult } from "../domain/trip/results.js";
import { discoverActivityCandidates } from "../services/activityCandidates.js";
import { generateItineraryJson } from "../services/geminiItinerary.js";
import { planTripContext } from "../services/planTrip.js";
import { fictionalItinerary, fixtureItinerary } from "../mcp/itineraryFixture.js";
import { rankingResponseSchema } from "../domain/trip/itineraryContracts.js";
import { bearer, listen, post, setEnv, signingFixture, userA, userB } from "../test-support/http.js";

const stamp = "2030-01-02T12:00:00.000Z";
const now = () => Date.parse(stamp);
const startDate = "2030-01-03";
const endDate = "2030-01-04";
const currency = "INR";
const source = { provider: "Fixture evidence", dataset: "dated", collectedAt: stamp };
const activity = (id, setting = "indoor", extra = {}) => ({ id, title: id, kind: "attraction", setting, ...extra });
const contextResult = (agent, data) => ({ agent, status: "success", collectedAt: stamp, sources: [source], data });
const dated = (itineraryOptions = {}, extra = {}) => ({
  destination: { name: "Fictional City", coordinates: { latitude: 0, longitude: 0 } },
  startDate, endDate, currency, timeZone: "UTC", travellerCount: 2, itineraryOptions, ...extra,
});
const weather = (kind, description = "rain") => contextResult("weather", { days: [{
  date: startDate, kind, description, temperatureMinC: 15, temperatureMaxC: 20,
  ...(kind === "forecast" ? { forecastForAt: startDate + "T10:00:00Z" } : { climateMonth: 1 }),
}] });
const exhibition = (id, start, end, date = startDate) => ({
  id, name: id, date, ...(start && { startsAt: date + "T" + start + ":00Z" }),
  ...(end && { endsAt: date + "T" + end + ":00Z" }), source,
});

test("fictional dated plan blocks travel, favours indoor rain options, respects timed events and rejects unaffordable prices", async () => {
  const { data } = await fixtureItinerary(fictionalItinerary, { signal: new AbortController().signal });
  assert.deepEqual(data.days.map(({ date, dayNumber }) => [date, dayNumber]), [[startDate, 1], [endDate, 2]]);
  assert.equal(data.details.transport.arrivalAt, startDate + "T11:00:00.000Z");
  assert.equal(data.details.transport.arrivalEvidence, "estimated_from_route");
  assert.equal(data.days[0].weather, "rain_forecast");
  assert.deepEqual(data.days[0].activities.map(({ kind }) => kind), ["attraction", "event"]);
  assert.equal(data.days[0].activities[0].title, "Fixture museum");
  assert.equal(data.days[0].activities[1].schedule.start, "16:00");
  assert.equal(data.days[1].activities[0].title, "Fixture garden");
  assert.equal(data.details.accommodation.title, "Fixture guesthouse");
  assert.equal(data.details.budget.knownBaseMinor, 330000);
  assert.equal(data.details.budget.additionalKnownMinor, 0);
  assert.equal(data.details.budget.feasibility, "unknown");
  assert.ok(data.details.unscheduled.some(({ reason }) => reason === "known_cost_exceeds_budget"));
});

test("the itinerary keeps arrival uncertain and uses a supplied return cutoff", async () => {
  const candidates = [activity("morning"), activity("late", "indoor", { window: { start: "16:00", end: "20:00" } })];
  const context = await getItinerary(dated({ candidates, journey: { returnDepartureAt: endDate + "T13:00:00Z" } }), {
    needsJourney: true, now,
  });
  assert.equal(context.data.details.transport.arrivalEvidence, "unknown");
  assert.equal(context.data.days[0].activities.length, 0);
  assert.equal(context.data.days[1].travel, "return_day");
  assert.deepEqual(context.data.days[1].activities.map(({ title }) => title), ["morning"]);
  assert.ok(context.limitations.some((note) => /transfers and opening hours/.test(note)));
  assert.equal(context.data.days[1].activities[0].openingHours, "unknown");
  assert.equal(context.status, "partial");
});

test("historical climate does not drive rain ranking, and explicit interests influence flexible visits", async () => {
  const input = dated({ maxActivitiesPerDay: 1, candidates: [
    activity("a_outdoor", "outdoor", { tags: ["gardens"] }), activity("b_indoor"),
  ] }, { interests: ["gardens"] });
  const seasonal = await getItinerary(input, { results: { weather: weather("climate_estimate") }, now });
  assert.equal(seasonal.data.days[0].activities[0].title, "a_outdoor");
  assert.equal(seasonal.data.days[0].weather, "climate_estimate");
  const forecast = await getItinerary(input, { results: { weather: weather("forecast") }, now });
  assert.equal(forecast.data.days[0].activities[0].title, "b_indoor");
});

test("overlapping and untimed events are omitted and late events do not appear on unrelated dates", async () => {
  const events = contextResult("events", { events: [
    exhibition("midday", "13:30", "15:30"),
    exhibition("overlap", "14:00", "15:00"),
    exhibition("untimed"),
    exhibition("after trip", "17:00", "18:00", "2030-01-06"),
  ] });
  const result = await getItinerary(dated({ candidates: [activity("only"), activity("evening")] }), { results: { events }, now });
  const { days, details } = result.data;
  assert.deepEqual(days.flatMap(({ activities }) => activities.filter(({ kind }) => kind === "event").map(({ title }) => title)), ["midday"]);
  assert.equal(details.unscheduled.filter(({ reason }) => reason === "event_schedule_conflict").length, 1);
  assert.equal(details.unscheduled.filter(({ reason }) => reason === "event_time_unknown").length, 1);
  const malformed = structuredClone(result);
  malformed.data.days[0].activities.at(-1).schedule.start = "13:45";
  assert.throws(() => validateAgentResult(malformed));
});

test("cross-midnight events occupy their known interval without duplicate listings", async () => {
  const event = { ...exhibition("night-listing", "21:00"), endsAt: endDate + "T11:00:00Z" };
  const events = contextResult("events", { events: [event, exhibition("other", "10:00", "11:00", endDate)] });
  const result = await getItinerary(dated({}), { results: { events }, now });
  assert.equal(result.data.days[0].activities[0].schedule.end, "24:00");
  assert.equal(result.data.days[1].activities.length, 0);
  assert.equal(result.data.details.unscheduled[0].reason, "event_schedule_conflict");
});

test("selected quoted event admissions and transport and lodging are not charged twice", async () => {
  const budget = getBudget({
    startDate, endDate, currency, travellerCount: 2, transportModes: ["TRANSIT"], totalBudget: { amountMinor: 90000 },
    budgetOptions: {
      journeyDirection: "one_way", lodgingNotNeeded: true, eventIds: ["paid"],
      transport: [{ id: "rail", label: "Fictional rail", mode: "TRANSIT", direction: "one_way", departureDate: startDate,
        price: { currency, scope: "party", amountMinor: 60000 } }],
    },
  }, { now, quotes: { admissions: [{
    eventId: "paid", date: startDate, source, availability: "available", environment: "live",
    price: { currency, scope: "party", amountMinor: 25000 },
  }] } });
  const events = contextResult("events", { events: [exhibition("paid", "15:00", "16:30")] });
  const result = await getItinerary(dated({ journey: { arrivalAt: startDate + "T12:00:00Z" } }, { totalBudget: { amountMinor: 90000 } }), {
    results: { budget, events }, now,
  });
  const [event] = result.data.days[0].activities;
  assert.equal(event.priceEvidence.priceType, "provider_quote");
  assert.equal(event.priceEvidence.countedInBudget, true);
  assert.equal(result.data.details.budget.knownBaseMinor, 85000);
  const otherDate = contextResult("events", { events: [exhibition("paid", "15:00", "16:30", endDate)] });
  const mismatched = await getItinerary(dated(), { results: { budget, events: otherDate }, now });
  assert.equal(mismatched.data.days[1].activities[0].priceEvidence.countedInBudget, false);
  assert.equal(result.data.details.budget.additionalKnownMinor, 0);
  assert.equal(result.data.details.budget.feasibility, "unknown");
});

test("without attractions or events the service returns all requested dates and a valid partial result", async () => {
  const result = await getItinerary(dated(), { now });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.data.days.map(({ activities }) => activities), [[], []]);
  assert.equal(result.data.details.budget.coverage, "unavailable");
  assert.equal(result.data.details.assistance, "deterministic");
});

test("only a grounded ranking can influence the deterministic planner, and invalid dates and IDs fall back", async () => {
  const input = dated({ aiAssisted: true, maxActivitiesPerDay: 1, candidates: [activity("a"), activity("b")] });
  let calls = 0;
  const valid = await getItinerary(input, {
    aiEnabled: true, now, generate: async ({ data }) => {
      calls++;
      assert.equal(data.candidates[1].id, "c2");
      assert.equal(data.candidates[1].title, undefined);
      return { ranking: [{ id: "c2", date: startDate }] };
    },
  });
  assert.equal(valid.data.details.assistance, "ai_assisted");
  assert.equal(valid.data.days[0].activities[0].title, "b");
  for (const ranking of [
    [{ id: "invented", date: startDate }],
    [{ id: "c2", date: "2030-01-06" }],
    [{ id: "c2", date: startDate, start: "35:99" }],
  ]) {
    const fallback = await getItinerary(input, { aiEnabled: true, now, generate: async () => { calls++; return { ranking }; } });
    assert.equal(fallback.data.details.assistance, "deterministic_fallback");
    assert.equal(fallback.data.days[0].activities[0].title, "a");
  }
  const policyOff = await getItinerary(input, { now, generate: () => assert.fail("Policy must prevent AI requests.") });
  assert.equal(policyOff.data.details.assistance, "deterministic_fallback");
  assert.equal(calls, 4);
});

test("Gemini sends a structured bounded request and malformed output and timeout trigger a deterministic fallback", async (t) => {
  setEnv(t, { GEMINI_API_KEY: "fixture-gemini-only", ITINERARY_GEMINI_MODEL: undefined, PROVIDER_TIMEOUT_MS: 150 });
  let timeout = false;
  let calls = 0;
  const postModel = t.mock.method(axios, "post", async (url, body, config) => {
    calls++;
    assert.ok(url.endsWith("/gemini-3.1-flash-lite:generateContent"));
    assert.ok(!url.includes("fixture-gemini-only"));
    assert.equal(config.headers["x-goog-api-key"], "fixture-gemini-only");
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.equal(body.generationConfig.responseJsonSchema.type, "object");
    assert.equal(body.generationConfig.candidateCount, 1);
    assert.equal(body.generationConfig.maxOutputTokens, 2048);
    assert.doesNotMatch(JSON.stringify(body), /Fictional City|fixture-gemini-only/);
    if (timeout) return new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("Cancellation not observed")), 1000);
      config.signal.addEventListener("abort", () => { clearTimeout(timer); reject(config.signal.reason); }, { once: true });
    });
    return { data: { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "invalid JSON" }] } }] } };
  });
  const request = dated({ aiAssisted: true, candidates: [activity("museum")] });
  const malformed = await getItinerary(request, { aiEnabled: true, now });
  assert.equal(malformed.data.details.assistance, "deterministic_fallback");
  timeout = true;
  await assert.rejects(generateItineraryJson({ instruction: "rank", data: {}, schema: rankingResponseSchema }), { code: "provider_timeout" });
  const timedOut = await getItinerary(request, { aiEnabled: true, now });
  assert.equal(timedOut.data.details.assistance, "deterministic_fallback");
  assert.equal(postModel.mock.callCount(), 3);
  assert.equal(calls, 3);
});

test("candidate discovery respects user coverage, deduplicates stable Places IDs and cancels slow requests", async (t) => {
  setEnv(t, { PROVIDER_TIMEOUT_MS: 150 });
  const started = [];
  const fixture = { name: "Fixture Gallery", place_id: "xyz", types: ["museum"], price_level: 4, opening_hours: { open_now: true } };
  const evidence = await discoverActivityCandidates({
    coordinates: { latitude: 0, longitude: 0 }, supplied: [activity("lunch", "unknown", { kind: "meal" })], lodgingCovered: true,
  }, {
    key: "places-test-only", places: async ({ types, signal }) => {
      started.push(types[0]);
      assert.ok(!signal.aborted);
      return [fixture, fixture];
    },
  });
  assert.deepEqual(started.sort(), ["museum", "tourist_attraction"]);
  assert.deepEqual(evidence.candidates.map(({ id }) => id), ["google:xyz"]);
  assert.equal(evidence.candidates[0].price, undefined);
  assert.equal(evidence.candidates[0].window, undefined);
  const timedOut = await discoverActivityCandidates({ coordinates: { latitude: 0, longitude: 0 } }, {
    key: "places-test-only", places: ({ signal }) => new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("Cancellation not received")), 1000);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    }),
  });
  assert.deepEqual(timedOut.candidates, []);
  assert.match(timedOut.warnings[0], /timed out/);
});

function mockTravel(t) {
  setEnv(t, {
    JWT_SECRET: signingFixture, TRIP_PLANNER_EXECUTION: "mcp", PROVIDER_TIMEOUT_MS: 6000,
    OPENWEATHER_API_KEY: "weather-test-only", GOOGLE_MAPS_API_KEY: "places-test-only",
    TICKETMASTER_API_KEY: "events-test-only", GEMINI_API_KEY: "gemini-test-only",
    ITINERARY_AI_MODE: "assisted", ITINERARY_PLACES_DISCOVERY: "enabled", RATE_LIMIT_PROVIDER_MAX: 1,
  });
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const plan = {
    origin: "Fixture Origin", destination: { name: "Fixture Destination", coordinates: { latitude: 0, longitude: 0 } },
    startDate: day, endDate: day, currency, timeZone: "UTC", travellerCount: 2,
    totalBudget: { amountMinor: 500000 },
    budgetOptions: {
      lodgingNotNeeded: true, journeyDirection: "one_way",
      driving: { currency, fuelMinorPerLitre: 10000, mileageMetresPerLitre: 20000, vehicles: 1, additionalMinorPerVehicleJourney: 0 },
      expenses: ["food", "activities", "local_transport", "other"].map((category) => ({
        category, price: { amountMinor: 0, currency, scope: "party" },
      })),
    },
    itineraryOptions: { candidates: [activity("museum")], journey: { outboundDepartureAt: day + "T08:00:00Z" } },
  };
  const calls = [];
  t.mock.method(axios, "get", async (url, { params }) => {
    if (url.endsWith("/forecast/daily")) {
      calls.push("weather");
      return { data: { list: [{
        dt: Date.parse(day + "T12:00:00Z") / 1000, temp: { min: 8, max: 18 }, weather: [{ description: "Rain forecast" }],
      }] } };
    }
    if (url.endsWith("/events.json")) {
      calls.push("events");
      return { data: { _embedded: { events: [{ id: "fixture", name: "Fictional show", dates: {
        start: { localDate: day, dateTime: day + "T18:00:00Z" }, end: { dateTime: day + "T19:00:00Z" },
      } }] } } };
    }
    assert.ok(url.endsWith("/nearbysearch/json"));
    calls.push("places:" + params.type);
    return { data: { status: "OK", results: [{
      name: "Fixture " + params.type, place_id: "provider-" + params.type, types: [params.type], vicinity: "Fixture Location",
    }] } };
  });
  t.mock.method(axios, "post", async (url) => {
    if (url.endsWith(":computeRoutes")) {
      calls.push("maps");
      return { data: { routes: [{ distanceMeters: 100000, duration: "10800s" }] } };
    }
    assert.ok(url.endsWith(":generateContent"));
    calls.push("gemini");
    return { data: { candidates: [{ content: { parts: [{ text: JSON.stringify({ ids: ["c1"] }) }] } }] } };
  });
  return { plan, calls };
}

const stable = (value) => JSON.parse(JSON.stringify(value, (key, data) => ["collectedAt", "createdAt"].includes(key) ? undefined : data));

test("authenticated planning invokes all five tools in order on the private transport, with direct result parity", async (t) => {
  const { plan, calls } = mockTravel(t);
  const buckets = new Map();
  const app = createApp({ rateStore: async ({ key }) => {
    const next = (buckets.get(key) ?? 0) + 1;
    buckets.set(key, next);
    return next;
  } });
  const base = await listen(t, app);
  assert.equal((await post(base, "/trip/plan", plan)).status, 401);
  const mcp = await post(base, "/trip/plan", plan, bearer());
  assert.equal(mcp.status, 200);
  assert.equal(mcp.headers.get("X-Trip-Mcp-Protocol"), "2026-07-28");
  assert.equal(mcp.headers.get("X-Trip-Mcp-Invocations"), "5");
  const mcpTrip = (await mcp.json()).tripPlan;
  assert.equal(mcpTrip.itinerary.data.details.transport.arrivalEvidence, "estimated_from_route");
  assert.equal(mcpTrip.itinerary.data.details.budget.knownBaseMinor, mcpTrip.budget.data.total.amountMinor);
  assert.deepEqual(calls.toSorted(), ["events", "maps", "weather"]);
  assert.equal((await post(base, "/trip/plan", plan, bearer())).status, 429);
  assert.equal(calls.length, 3);
  process.env.TRIP_PLANNER_EXECUTION = "direct";
  const direct = await post(base, "/trip/plan", plan, bearer(userB));
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get("X-Trip-Mcp-Invocations"), "0");
  assert.deepEqual(stable((await direct.json()).tripPlan), stable(mcpTrip));
  assert.equal(calls.length, 6);
});

test("basic plans with provider access enabled make no additional Places or AI calls", async (t) => {
  const setup = mockTravel(t);
  const { itineraryOptions, totalBudget, budgetOptions, ...plan } = setup.plan;
  const context = await planTripContext(plan, { ownerId: userA });
  assert.equal(context.results.itinerary, null);
  assert.equal(context.execution.discoveredTools.length, 5);
  assert.equal(context.execution.invokedTools.length, 3);
  assert.deepEqual(setup.calls.toSorted(), ["events", "maps", "weather"]);
});

test("explicit discovery reuses caller attractions and budget lodging, and failure in the fifth tool preserves travel results", async (t) => {
  const { plan, calls } = mockTravel(t);
  plan.itineraryOptions.discoverPlaces = true;
  const context = await planTripContext(plan, {
    ownerId: userA, itineraryAgent: () => { throw new Error("Untrusted itinerary diagnostic"); },
  });
  assert.equal(context.execution.invokedTools.at(-1), "generate_itinerary");
  assert.deepEqual(context.execution.invokedTools.slice(-2), ["optimise_budget", "generate_itinerary"]);
  assert.equal(context.results.itinerary.status, "failure");
  assert.equal(context.results.maps.status, "success");
  assert.equal(context.results.events.status, "success");
  assert.equal(context.results.budget.status, "success");
  assert.equal(context.execution.closed, true);
  assert.deepEqual(calls.toSorted(), ["events", "maps", "places:restaurant", "weather"]);
  assert.doesNotMatch(JSON.stringify(context), /Untrusted itinerary diagnostic/);
});

test("standalone generation preserves the undated display, save and Calendar fields with a grounded Gemini response", async (t) => {
  const { calls } = mockTravel(t);
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await post(base, "/itinerary/generate", {
    destination: { name: "Fixture City", lat: 0, lng: 0 }, days: 2, importType: "luxury",
  }, bearer());
  assert.equal(response.status, 200);
  const { itinerary } = await response.json();
  assert.deepEqual(itinerary.map(({ day_number }) => day_number), [1, 2]);
  assert.equal(itinerary[0].date, undefined);
  assert.equal(itinerary[0].stay_at, "Fixture lodging");
  assert.equal(itinerary[0].meals.breakfast.name, "Fixture restaurant");
  assert.equal(itinerary[0].morning_visits[0].name, "Fixture tourist_attraction");
  assert.ok(itinerary[0].morning_experience.length);
  assert.equal(calls.filter((item) => item === "gemini").length, 1);
  assert.equal(calls.filter((item) => item.startsWith("places:")).length, 4);
});


test("an explicit Places request under disabled server policy produces a warning without provider calls", async (t) => {
  const { plan, calls } = mockTravel(t);
  process.env.ITINERARY_PLACES_DISCOVERY = "disabled";
  plan.itineraryOptions.discoverPlaces = true;
  const context = await planTripContext(plan, { ownerId: userA });
  assert.equal(context.execution.invokedTools.at(-1), "generate_itinerary");
  assert.ok(context.results.itinerary.warnings.some((value) => value.includes("disabled by server policy")));
  assert.deepEqual(calls.toSorted(), ["events", "maps", "weather"]);
});
