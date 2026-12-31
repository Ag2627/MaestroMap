import assert from "node:assert/strict";
import test from "node:test";
import { apiPost, SESSION_EXPIRED_EVENT } from "../src/lib/api.js";
import {
  buildPlannerRequest, decimalToInteger, formatPartyMoney, formatTravelDuration,
  initialPlannerFields, operationGate, plannerActivity, tripNights,
} from "../src/lib/planner.js";

function request(fields = {}, capabilities, place = {}) {
  return buildPlannerRequest({
    origin: { name: " Fixture origin ", coordinates: { latitude: 0, longitude: 0 } },
    destination: { name: "Fixture destination" }, ...place, capabilities,
    fields: { ...initialPlannerFields, startDate: "2027-03-14", endDate: "2027-03-16", ...fields },
  });
}

test("the basic request keeps zero coordinates and omits optional agents and unknown traveller counts", () => {
  assert.deepEqual(request(), {
    origin: { name: "Fixture origin", coordinates: { latitude: 0, longitude: 0 } },
    destination: { name: "Fixture destination" }, startDate: "2027-03-14", endDate: "2027-03-16",
    transportModes: ["DRIVE"], currency: "INR",
  });
  assert.equal(tripNights("2027-03-14", "2027-03-16"), 2);
  assert.equal(tripNights("2027-03-14", "2027-03-14"), 0);
});

test("budget options label price scope and retain known zero prices across optional categories", () => {
  const result = request({
    people: "3", mode: "DRIVE", secondMode: "TRANSIT", budget: true, total: "1000.55", direction: "return",
    fare1: "300", fareMode1: "TRANSIT", fareScope: "per_traveller", fuel: "98.52", mileage: "12.125", vehicles: "1",
    toll: "0", rooms: "2", occupancy: "2", lodgingRate: "220.02", taxesIncluded: true, food: "0",
    accommodationStyle: "Hostel",
  });
  assert.deepEqual(result.totalBudget, { amountMinor: 100055 });
  assert.deepEqual(result.transportModes, ["DRIVE", "TRANSIT"]);
  assert.deepEqual(result.budgetOptions.driving, {
    currency: "INR", fuelMinorPerLitre: 9852, mileageMetresPerLitre: 12125, vehicles: 1, additionalMinorPerVehicleJourney: 0,
  });
  assert.equal(result.budgetOptions.transport[0].price.scope, "per_traveller");
  assert.equal(result.budgetOptions.transport[0].returnDate, result.endDate);
  const lodging = result.budgetOptions.accommodation[0];
  assert.equal(lodging.price.amountMinor, 22002);
  assert.equal(lodging.price.scope, "per_room_per_night");
  assert.equal(lodging.checkOut, result.endDate);
  assert.deepEqual(result.budgetOptions.expenses, [{ category: "food", price: { amountMinor: 0, currency: "INR", scope: "party" } }]);
  assert.deepEqual(request({ budget: true }).budgetOptions, {});
});

test("the dated itinerary can run without budget or provider integrations", () => {
  const fields = { itinerary: true, discover: true, ai: true, interests: "Art, music, Art", timeZone: "Asia/Kolkata",
    ideas: "Fixture museum\n\nFixture garden" };
  const basic = request(fields);
  assert.equal(basic.budgetOptions, undefined);
  assert.deepEqual(basic.preferences, { interests: ["Art", "music"] });
  assert.deepEqual(basic.itineraryOptions, { candidates: [
    { title: "Fixture museum", kind: "attraction", id: "your-place-1" },
    { title: "Fixture garden", kind: "attraction", id: "your-place-2" },
  ] });
  const explicit = request(fields, { placesDiscovery: true, aiAssistance: true });
  assert.equal(explicit.itineraryOptions.aiAssisted, true);
  assert.equal(explicit.itineraryOptions.discoverPlaces, true);
  assert.equal(request({ ...fields, itinerary: false }, { placesDiscovery: true, aiAssistance: true }).itineraryOptions, undefined);
});

test("invalid dates, reversed ranges, transport preferences, locations and conflicting price inputs are rejected", () => {
  for (const fields of [
    { startDate: "2027-02-30" }, { endDate: "2027-03-13" }, { endDate: "2027-04-15" }, { mode: "TRAIN" },
    { timeZone: "Mars/Valley" }, { people: "0" }, { people: "51" }, { people: "1.5" },
    { budget: true, fare1: "100", fareMode1: "DRIVE" },
    { budget: true, fare1: "100", fareMode1: "FLIGHT", direction: "one_way" },
    { budget: true, direction: "return", fuel: "100", mileage: "0" },
    { budget: true, people: "3", rooms: "1", occupancy: "2", lodgingRate: "100" },
  ]) assert.throws(() => request(fields));
  assert.throws(() => request({}, {}, { origin: { name: "Unusable", coordinates: { latitude: -95, longitude: 0 } } }), /valid origin/i);
});

test("money conversion is exact, validates scale and gives known zero a distinct display", () => {
  assert.equal(decimalToInteger(""), undefined);
  assert.equal(decimalToInteger("0.00"), 0);
  assert.equal(decimalToInteger("123.04"), 12304);
  assert.equal(decimalToInteger("90071992547409.91"), Number.MAX_SAFE_INTEGER);
  for (const value of ["-10", "1.234", "1e2", "1.", "1,000", "90071992547409.92"]) assert.throws(() => decimalToInteger(value));
  assert.equal(formatPartyMoney(null, "INR"), "Unavailable");
  assert.match(formatPartyMoney(0, "INR"), /0/);
  assert.equal(formatTravelDuration(0), "0 min");
  assert.equal(formatTravelDuration(null), "Duration unavailable");
});

test("agent statuses come from evidence and show MCP only for a supported protocol with actual invocations", () => {
  const agents = { weather: { status: "partial" }, maps: { status: "success" }, events: { status: "empty" },
    budget: { status: "failure" }, itinerary: { status: "skipped" } };
  const view = { agents, execution: { mode: "mcp", mcpInvocations: 3, protocolVersion: "2026-07-28" } };
  assert.equal(plannerActivity(view).usedMcp, true);
  assert.deepEqual(plannerActivity(view).agents.map(({ status }) => status), ["Partial", "Complete", "No matches", "Unavailable", "Skipped"]);
  assert.equal(plannerActivity({ ...view, execution: { ...view.execution, mcpInvocations: 0 } }).usedMcp, false);
  assert.equal(plannerActivity({ ...view, execution: { ...view.execution, protocolVersion: null } }).usedMcp, false);
  assert.equal(plannerActivity({ ...view, execution: { mode: "direct" } }).direct, true);
  assert.equal(plannerActivity(null).agents.at(-1).status, "Not requested");
});

test("coordinated request and save gates reject duplicate submissions and ignore stale completions", () => {
  const gate = operationGate();
  const first = gate.begin();
  assert.equal(gate.begin(), null);
  gate.cancel();
  assert.equal(first.signal.aborted, true);
  assert.equal(gate.current(first), false);
  const second = gate.begin();
  gate.finish(first);
  assert.equal(gate.current(second), true);
  gate.finish(second);
  assert.equal(gate.begin().signal.aborted, false);
});

test("the shared API sends the JWT and caller cancellation, surfaces retry timing and clears expired sessions", async (t) => {
  const controller = new AbortController();
  const storage = new Map([["token", "fictional-session"], ["user", "{}"]]);
  const events = new EventTarget();
  let expired = false;
  events.addEventListener(SESSION_EXPIRED_EVENT, () => { expired = true; });
  const descriptors = ["window", "localStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: (name) => storage.get(name), removeItem: (name) => storage.delete(name) },
  });
  t.after(() => {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(url, /^\/trip\/plan\?/);
    assert.equal(options.headers.get("Authorization"), "Bearer fictional-session");
    assert.equal(options.signal, controller.signal);
    return Response.json({ message: "Quota exceeded." }, { status: 429, headers: { "Retry-After": "9" } });
  });
  await assert.rejects(apiPost("/trip/plan?snapshot=1", request(), { signal: controller.signal }), { status: 429, message: "Quota exceeded. Retry in 9s." });
  fetch.mock.mockImplementation(() => Response.json({ message: "Sign in to continue." }, { status: 401 }));
  await assert.rejects(apiPost("/trip/plan", request()), { status: 401 });
  assert.equal(storage.has("token"), false);
  assert.equal(expired, true);
});
