import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import express from "express";
import puppeteer from "puppeteer";
import { getBudget, budgetInputForTrip } from "../agents/Budget.js";
import { getItinerary, itineraryInputForTrip } from "../agents/ItineraryPlanner.js";
import { createTripContext } from "../domain/trip/context.js";
import { toLegacyPlan } from "../domain/trip/legacyPlan.js";
import { createPlannerView } from "../domain/trip/plannerView.js";
import { createSavedPlanSnapshot } from "../domain/trip/savedPlan.js";
import { compareEvidence } from "../services/comparisonEvidence.js";

const owner = "65a000000000000000000001";
const savedId = "65a000000000000000000013";
const legacyId = "65a000000000000000000014";
const stamp = "2030-01-02T12:00:00.000Z";
const source = { provider: "Fictional test provider", dataset: "offline_browser_fixture", collectedAt: stamp };
const fixtureResult = (agent, data, options = {}) => ({ agent, status: "success", collectedAt: stamp, sources: [source], data, ...options });
const clientDir = fileURLToPath(new URL("../../Client/", import.meta.url));
const screenshots = resolve(process.env.PLANNER_SCREENSHOTS || join(clientDir, "phase10.local"));
const executablePath = process.env.PLANNER_BROWSER;
if (!executablePath) throw new Error("Set PLANNER_BROWSER to an installed Chrome or Edge executable.");

async function fixtureContext(input, mode) {
  const context = createTripContext(input);
  const { request: trip } = context;
  const route = { id: "fixture-route", transportMode: "DRIVE", distanceMeters: 42000, durationSeconds: 3000, source, availability: "available",
    geometry: { encoding: "google_encoded_polyline", value: "??AA" } };
  const failure = (agent) => ({ agent, status: "failure", collectedAt: stamp, sources: [],
    reason: { code: "provider_failure", message: "Fixture provider unavailable." } });
  const offline = trip.destination.name === "Offline destination";
  const emptyEvents = trip.destination.name === "Fixture Hills";
  const weather = offline ? failure("weather") : fixtureResult("weather", {
    days: [{ date: trip.startDate, kind: "forecast", temperatureMinC: 12, temperatureMaxC: 19, description: "Rain showers",
      forecastForAt: trip.startDate + "T12:00:00.000Z" }, ...(trip.startDate !== trip.endDate ? [{
        date: trip.endDate, kind: "climate_estimate", temperatureMinC: 14, temperatureMaxC: 25,
        description: "Fixture seasonal range", climateMonth: Number(trip.endDate.slice(5, 7)),
      }] : [])],
  }, { status: "partial", reason: { code: "forecast_horizon", message: "Only one fixture forecast day is available." } });
  const maps = offline ? failure("maps") : fixtureResult("maps", { alternatives: [route, { ...route, id: "other-route", distanceMeters: 51000 }] });
  const events = offline ? failure("events") : emptyEvents ? fixtureResult("events", { events: [] }, {
    status: "empty", reason: { code: "no_events", message: "Fixture listings returned no events." },
  }) : fixtureResult("events", { events: [{ id: "fixture-song", name: "Fictional evening concert", date: trip.endDate,
    startsAt: trip.endDate + "T17:00:00.000Z", endsAt: trip.endDate + "T18:00:00.000Z", localTime: "17:00",
    venue: { name: "Fictional town hall" }, source, url: "https://events.example.test/fixture" }] });
  const budget = trip.budgetOptions && getBudget(budgetInputForTrip(trip), { mapsResult: maps, now: () => Date.parse(stamp) });
  const itinerary = trip.itineraryOptions && await getItinerary(itineraryInputForTrip(trip), {
    results: { weather, maps, events, budget }, now: () => Date.parse(stamp), aiEnabled: false,
  });
  return { ...context, completedAt: stamp, results: { weather, maps, events, budget, itinerary },
    execution: { mode, protocolVersion: mode === "mcp" ? "2026-07-28" : null, invokedTools: mode === "mcp"
      ? ["get_weather", "get_routes", "get_events", ...(budget ? ["optimise_budget"] : []), ...(itinerary ? ["generate_itinerary"] : [])] : [] },
  };
}

const app = express();
app.use(express.json({ limit: "256kb" }));
const requests = [];
const saves = [];
let savedSnapshot;
const oldTrip = {
  _id: legacyId, user: owner, destinationName: "Legacy fixture", createdAt: stamp,
  itineraryData: [{ day_number: 1, stay_at: "Legacy fixture inn", morning_visits: [{ name: "Legacy fixture garden", description: "Saved earlier." }] }],
};
app.get("/trip/planner-capabilities", (req, res) => {
  assert.equal(req.get("Authorization"), "Bearer browser-fixture");
  res.json({ aiAssistance: false, placesDiscovery: false });
});
app.post("/trip/plan", async (req, res) => {
  assert.equal(req.get("Authorization"), "Bearer browser-fixture");
  assert.deepEqual({ ...req.query }, { snapshot: "1", view: "planner" });
  requests.push(req.body);
  const name = req.body.destination.name;
  if (name === "Slow destination") await delay(750);
  if (name === "Limited destination") return res.set("Retry-After", "7").status(429).json({ message: "Too many requests." });
  if (name === "Expired session") return res.status(401).json({ message: "Sign in to continue." });
  const ctx = await fixtureContext(req.body, name === "Fixture Hills" ? "direct" : "mcp");
  const plan = toLegacyPlan(ctx);
  const planner = createPlannerView(ctx);
  if (!plan.success) return res.status(502).json({ ...plan, planner, message: "Trip planning providers are unavailable." });
  if (!res.destroyed) res.json({ ...plan, planner, snapshot: createSavedPlanSnapshot(ctx) });
});
app.post("/itinerary/save-plan", (req, res) => {
  assert.equal(req.get("Authorization"), "Bearer browser-fixture");
  saves.push(req.body);
  if (saves.length === 1) return res.status(503).json({ message: "Save is temporarily unavailable." });
  savedSnapshot = req.body.snapshot;
  res.status(201).json({ id: savedId, schemaVersion: 2, reused: false });
});
app.get("/itinerary/my-trips", (_req, res) => res.json({ itineraries: [oldTrip] }));
app.get("/itinerary/:id", (req, res) => {
  if (req.params.id === legacyId) return res.json(oldTrip);
  return res.json({ _id: savedId, schemaVersion: 2, destinationName: savedSnapshot.request.destination.name, snapshot: savedSnapshot, user: owner });
});
app.post("/trip/compare", async (req, res) => {
  assert.equal(req.get("Authorization"), "Bearer browser-fixture");
  assert.equal(req.body.destinations.length, 2);
  const { origin, startDate, endDate, transportModes, currency, travellerCount } = req.body;
  const common = { origin, startDate, endDate, transportModes, currency, travellerCount };
  const contexts = await Promise.all(req.body.destinations.map(({ location }) => fixtureContext({ ...common, destination: location }, "direct")));
  res.json({ comparison: { ...compareEvidence(contexts, req.body), execution: { mode: "direct", timedOut: false }, shared: req.body } });
});
app.use(express.static(join(clientDir, "dist")));
app.use((_req, res) => res.sendFile(join(clientDir, "dist", "index.html")));

const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true,
    args: ["--disable-background-networking", "--no-first-run", "--no-default-browser-check"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.isInterceptResolutionHandled()) return;
    if (request.url().startsWith(base + "/") || request.url().startsWith("data:")) void request.continue();
    else void request.abort();
  });
  await page.evaluateOnNewDocument((id) => {
    if (!sessionStorage.getItem("browser-fixture-started")) {
      localStorage.setItem("token", "browser-fixture");
      localStorage.setItem("user", JSON.stringify({ id, fullname: "Fixture Traveller" }));
      sessionStorage.setItem("browser-fixture-started", "yes");
    }
  }, owner);
  await mkdir(screenshots, { recursive: true });
  const waitText = (text, selector = "body") => page.waitForFunction((string, elem) =>
    document.querySelector(elem)?.innerText.includes(string), {}, text, selector);
  const clickButton = (label) => page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find(({ textContent }) => textContent.trim() === text);
    if (!button) throw new Error("Missing button: " + text);
    button.click();
  }, label);
  const clickToggle = (label) => page.evaluate((text) => {
    const field = [...document.querySelectorAll("label")].find(({ textContent }) => textContent.includes(text))?.querySelector("input");
    if (!field) throw new Error("Missing toggle: " + text);
    field.click();
  }, label);
  const open = (label) => page.evaluate((text) => {
    const item = [...document.querySelectorAll("summary")].find(({ textContent }) => textContent.trim() === text);
    if (!item) throw new Error("Missing disclosure: " + text);
    item.click();
  }, label);
  const fill = (selector, value) => page.evaluate((target, text) => {
    const field = document.querySelector(target);
    if (!field) throw new Error("Missing field: " + target);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }, selector, value);
  const countRequests = async (size) => {
    for (let seconds = 0; seconds < 3 && requests.length < size; seconds += 0.025) await delay(25);
    assert.equal(requests.length, size);
  };

  await page.setViewport({ width: 1440, height: 1030 });
  await page.goto(base + "/dashboard");
  await waitText("Plan a trip");
  await fill("#planner-origin", "Fixture Origin");
  await fill("#planner-destination", "Slow destination");
  await fill("#planner-startDate", "2030-01-03");
  await fill("#planner-endDate", "2030-01-02");
  await clickButton("Plan trip");
  assert.equal(await page.$eval("#planner-endDate", (input) => input.validity.rangeUnderflow), true);
  assert.equal(requests.length, 0);
  await fill("#planner-endDate", "2030-01-04");
  await page.$eval("#trip-planner button[type=submit]", (button) => { button.click(); button.click(); });
  await countRequests(1);
  await clickButton("Cancel request");

  await fill("#planner-destination", "Fixture Coast");
  await fill("#planner-people", "2");
  await clickToggle("Evaluate trip budget");
  await clickToggle("Create a dated itinerary");
  await fill("#planner-total", "12000");
  await open("Optional price estimates");
  await fill("#planner-direction", "one_way");
  await fill("#planner-fare1", "1000");
  await fill("#planner-fareMode1", "DRIVE");
  await fill("#planner-food", "0");
  await open("Itinerary options");
  await fill("#planner-ideas", "Fictional coastal museum");
  await waitText("Additional places discovery is unavailable.");
  await clickButton("Plan trip");
  await waitText("Fixture Origin to Fixture Coast", "[aria-label='Trip plan results']");
  await countRequests(2);
  assert.equal(requests[1].budgetOptions.expenses[0].price.amountMinor, 0);
  assert.equal(requests[1].itineraryOptions.aiAssisted, undefined);
  assert.equal(requests[1].itineraryOptions.discoverPlaces, undefined);
  await waitText("Historical climate estimate");
  await waitText("Forecasts missing for 1 of 2 dates");
  await waitText("Fictional evening concert");
  await waitText("Known subtotal");
  await waitText("2030-01-04", "[aria-label='Itinerary']");
  await open("Technical details");
  await waitText("MCP used · 5 tool calls");
  assert.doesNotMatch(await page.$eval("[aria-label='Trip plan results']", ({ innerText }) => innerText), /Slow destination/);
  await open("Optional price estimates");
  await open("Itinerary options");
  await page.screenshot({ path: join(screenshots, "unified-planner-desktop.png"), fullPage: true });

  await clickButton("Save trip");
  await waitText("Save is temporarily unavailable");
  await clickButton("Save trip");
  await waitText("Open saved trip");
  await waitText("Google Calendar is not configured.");
  assert.equal(saves.length, 2);
  assert.equal(saves[0].idempotencyKey, saves[1].idempotencyKey);
  assert.deepEqual(saves[0].snapshot, saves[1].snapshot);
  await page.goto(base + "/my-trips/" + savedId);
  await waitText("Saved trip snapshot");
  await waitText("Fictional coastal museum");
  await page.goto(base + "/my-trips/" + legacyId);
  await waitText("Legacy fixture garden");

  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(base + "/dashboard");
  await waitText("Plan a trip");
  await fill("#planner-origin", "Fixture Origin");
  await fill("#planner-destination", "Fixture Hills");
  await fill("#planner-startDate", "2030-01-03");
  await fill("#planner-endDate", "2030-01-04");
  await clickButton("Plan trip");
  await waitText("Fixture Origin to Fixture Hills");
  await waitText("The searched listings returned no matching events");
  await open("Technical details");
  await waitText("Direct execution");
  const viewport = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, width: window.innerWidth }));
  assert.equal(viewport.width, 390);
  assert.ok(viewport.content <= viewport.width + 1, JSON.stringify(viewport));
  await page.screenshot({ path: join(screenshots, "unified-planner-mobile.png"), fullPage: true });

  await fill("#planner-destination", "Limited destination");
  assert.equal(await page.$("[aria-label='Trip plan results']"), null);
  await clickButton("Plan trip");
  await waitText("Retry in 7s.");
  await fill("#planner-destination", "Offline destination");
  await clickButton("Plan trip");
  await waitText("Trip planning providers are unavailable.");
  assert.equal(await page.$("[aria-label='Trip plan results'] button[type=button]"), null);

  await page.goto(base + "/compare");
  await page.waitForSelector("#destination-a");
  await fill("#origin", "Fixture Origin");
  await fill("#destination-a", "Fixture Coast");
  await fill("#destination-b", "Fixture Hills");
  await fill("#startDate", "2030-01-03");
  await fill("#endDate", "2030-01-04");
  await fill("#people", "2");
  await clickButton("Compare destinations");
  await waitText("Comparable differences");
  await page.goto(base + "/dashboard");
  await waitText("Plan a trip");
  await fill("#planner-origin", "Fixture Origin");
  await fill("#planner-destination", "Expired session");
  await fill("#planner-startDate", "2030-01-03");
  await fill("#planner-endDate", "2030-01-04");
  await clickButton("Plan trip");
  await page.waitForFunction(() => !localStorage.getItem("token"));
  assert.deepEqual(errors, []);
  console.log("Desktop and mobile browser smoke checks passed. Screenshots saved to " + screenshots);
} finally {
  const serverClosed = new Promise((done) => server.close(done));
  server.closeAllConnections();
  if (browser) {
    const cancel = new AbortController();
    try {
      await Promise.race([browser.close(), delay(2000, null, { signal: cancel.signal }).then(() => {
        browser.disconnect();
        browser.process()?.kill();
      })]);
    } finally {
      cancel.abort();
    }
  }
  await serverClosed;
}
