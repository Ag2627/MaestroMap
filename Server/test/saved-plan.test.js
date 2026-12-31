import { createUpstreamAdmission } from "../services/upstreamAdmission.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import axios from "axios";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { getBudget } from "../agents/Budget.js";
import { createTripContext } from "../domain/trip/context.js";
import { createSavedPlanSnapshot, savedPlanBodyLimit } from "../domain/trip/savedPlan.js";
import { fictionalItinerary, fixtureItinerary } from "../mcp/itineraryFixture.js";
import Itinerary from "../models/Itinerary.js";
import { bearer, listen, post, setEnv, signingFixture, userA, userB } from "../test-support/http.js";

const stamp = "2030-01-02T12:00:00.000Z";
const source = { provider: "Fictional test provider", dataset: "phase9_fixture", collectedAt: stamp };
const headers = (owner = userA) => ({ Authorization: bearer(owner) });
const settings = (t) => setEnv(t, { JWT_SECRET: signingFixture, TRIP_PLANNER_EXECUTION: "direct",
  PROVIDER_TIMEOUT_MS: 4000, OPENWEATHER_API_KEY: "weather-fixture", GOOGLE_MAPS_API_KEY: "maps-fixture", TICKETMASTER_API_KEY: "events-fixture" });

async function planningContext() {
  const { startDate, endDate, travellerCount, currency, totalBudget } = fictionalItinerary;
  const context = createTripContext({ ...fictionalItinerary, origin: "Fixture Origin", preferences: { interests: ["museums"] } });
  const result = (agent, data) => ({ agent, status: "success", collectedAt: stamp, sources: [source], data });
  const maps = result("maps", { alternatives: [{
    id: "fixture-drive", transportMode: "DRIVE", distanceMeters: 120000, durationSeconds: 10800, availability: "available",
    source, geometry: { encoding: "google_encoded_polyline", value: "????" },
  }] });
  const budget = getBudget({
    startDate, endDate, travellerCount, currency, totalBudget, transportModes: ["DRIVE"],
    budgetOptions: { journeyDirection: "one_way", transport: [{
      id: "estimate", label: "Fixture fare", mode: "DRIVE", direction: "one_way", departureDate: startDate,
      price: { currency, amountMinor: 100000, scope: "party" },
    }] },
  }, { mapsResult: maps, now: () => Date.parse(stamp) });
  return {
    ...context, completedAt: stamp, execution: { ownerDebug: "private trace" },
    results: {
      maps, budget, itinerary: await fixtureItinerary(fictionalItinerary, { signal: new AbortController().signal }),
      weather: result("weather", { days: [{
        date: startDate, kind: "forecast", temperatureMinC: 12, temperatureMaxC: 20, description: "Fixture clouds",
        forecastForAt: startDate + "T10:00:00.000Z",
      }] }),
      events: result("events", { events: [{ id: "gig", name: "Fixture gig", date: startDate, source, url: "https://example.test/gig?token=private" }] }),
    },
  };
}

function testRepository(t) {
  const records = new Map();
  function project(record, includeDigest = false) {
    if (!record) return null;
    const row = { ...record };
    if (!includeDigest) delete row.saveDigest;
    return row;
  }
  const byOwner = ({ _id, user }) => {
    const row = records.get(String(_id));
    return row?.user.toString() === user ? row : null;
  };
  t.mock.method(Itinerary, "create", async (record) => {
    const model = new Itinerary(record);
    await model.validate();
    const row = model.toObject();
    if (records.has(String(row._id))) throw Object.assign(new Error("Duplicate fixture ID."), { code: 11000 });
    records.set(String(row._id), row);
    return row;
  });
  t.mock.method(Itinerary, "findOne", (query) => {
    const record = byOwner(query);
    return { then: (resolve) => resolve(project(record)), select: async () => project(record, true) };
  });
  t.mock.method(Itinerary, "findOneAndDelete", (query) => {
    const record = byOwner(query);
    if (record) records.delete(String(record._id));
    return record;
  });
  t.mock.method(Itinerary, "find", ({ user }) => ({
    select: (projection) => {
      assert.equal(projection, "-snapshot");
      return { sort: () => ({ skip: (offset) => ({ limit: (limit) =>
        [...records.values()].filter((row) => row.user.toString() === user).reverse().slice(offset, offset + limit).map((record) => {
          const row = project(record);
          delete row.snapshot;
          return row;
        }),
      }) }) };
    },
  }));
  return records;
}

test("versioned snapshots retain provenance but exclude route geometry, raw URLs and internal traces", async () => {
  const context = await planningContext();
  const snapshot = createSavedPlanSnapshot(context);
  assert.equal(snapshot.runId, context.runId);
  assert.equal(snapshot.request.timeZone, "UTC");
  assert.equal(snapshot.results.weather.data.days[0].kind, "forecast");
  assert.equal(snapshot.results.weather.collectedAt, stamp);
  assert.equal(snapshot.results.maps.data.alternatives[0].geometry, undefined);
  assert.equal(snapshot.results.events.data.events[0].url, undefined);
  assert.equal(snapshot.results.budget.data.details.candidates[0].breakdown[0].priceType, "user_provided");
  assert.equal(snapshot.results.itinerary.data.days[0].activities[0].source.dataset, "itinerary_candidates");
  assert.doesNotMatch(JSON.stringify(snapshot), /private trace|itineraryOptions|token=/);
});

test("authenticated versioned save, replay, legacy compatibility and owner-scoped reads require no upstream requests", async (t) => {
  settings(t);
  const records = testRepository(t);
  for (const method of ["get", "post"]) t.mock.method(axios, method, () => assert.fail("Unexpected upstream request"));
  const api = await listen(t, createApp());
  const payload = { idempotencyKey: randomUUID(), snapshot: createSavedPlanSnapshot(await planningContext()) };
  const legacy = await post(api, "/itinerary/save", { destinationName: "Legacy", itineraryData: [{ day_number: 1 }] }, bearer());
  assert.equal(legacy.status, 201);
  const legacyId = (await legacy.json()).id;
  assert.ok(legacyId);
  assert.equal((await post(api, "/itinerary/save-plan", payload)).status, 401);
  const create = await post(api, "/itinerary/save-plan", payload, bearer());
  const outcome = await create.json();
  assert.equal(create.status, 201, JSON.stringify(outcome));
  assert.equal(outcome.reused, false);
  const repeat = await post(api, "/itinerary/save-plan", { snapshot: payload.snapshot, idempotencyKey: payload.idempotencyKey }, bearer());
  assert.equal(repeat.status, 200);
  assert.deepEqual(await repeat.json(), { id: outcome.id, schemaVersion: 2, reused: true });
  const changed = structuredClone(payload);
  changed.snapshot.warnings.push("Deliberate change");
  assert.equal((await post(api, "/itinerary/save-plan", changed, bearer())).status, 409);
  const independentlyOwned = await post(api, "/itinerary/save-plan", payload, bearer(userB));
  assert.equal(independentlyOwned.status, 201);
  assert.notEqual((await independentlyOwned.json()).id, outcome.id);
  assert.equal(records.size, 3);

  const url = api + "/itinerary/" + outcome.id;
  const detail = await (await fetch(url, { headers: headers() })).json();
  assert.equal(detail.user, userA);
  assert.deepEqual(detail.snapshot, payload.snapshot);
  assert.equal(detail.snapshotProvenance, "client_submitted_snapshot");
  assert.equal(detail.saveDigest, undefined);
  assert.ok(detail.createdAt && detail.updatedAt);
  assert.equal((await fetch(url, { headers: headers(userB) })).status, 404);
  assert.equal((await fetch(url, { headers: headers(userB), method: "DELETE" })).status, 404);

  const list = await (await fetch(api + "/itinerary/my-trips?limit=1&offset=0", { headers: headers() })).json();
  assert.equal(list.itineraries.length, 1);
  assert.equal(list.itineraries[0]._id, outcome.id);
  assert.equal(list.itineraries[0].snapshot, undefined);
  assert.equal(list.itineraries[0].startDate, payload.snapshot.request.startDate);
  const old = await (await fetch(api + "/itinerary/" + legacyId, { headers: headers() })).json();
  assert.deepEqual(old.itineraryData, [{ day_number: 1 }]);
  assert.equal(old.schemaVersion, undefined);
  assert.equal((await fetch(url, { headers: headers(), method: "DELETE" })).status, 200);
  assert.equal((await fetch(url, { headers: headers() })).status, 404);
});

test("the new save route rejects forged owner IDs, malformed or oversized payloads before persisting", async (t) => {
  settings(t);
  const store = t.mock.method(Itinerary, "create", () => assert.fail("Invalid snapshot reached MongoDB"));
  const api = await listen(t, createApp());
  const base = createSavedPlanSnapshot(await planningContext());
  for (const patch of [
    { owner: userB }, { execution: {} }, { schemaVersion: 1 }, { request: { ...base.request, endDate: "2030-03-02" } },
    { results: { ...base.results, maps: { ...base.results.maps, data: { alternatives: [
      { ...base.results.maps.data.alternatives[0], geometry: { encoding: "google_encoded_polyline", value: "????" } },
    ] } } } },
  ]) {
    const response = await post(api, "/itinerary/save-plan", { idempotencyKey: randomUUID(), snapshot: { ...base, ...patch } }, bearer());
    assert.equal(response.status, 400);
  }
  assert.equal((await post(api, "/itinerary/save-plan", { user: userB, idempotencyKey: randomUUID(), snapshot: base }, bearer())).status, 400);
  assert.equal((await post(api, "/itinerary/save-plan", { junk: "x".repeat(savedPlanBodyLimit) }, bearer())).status, 413);
  assert.equal(store.mock.callCount(), 0);
});

test("the existing authenticated planner produces a saveable snapshot on request using the same provider calls", async (t) => {
  settings(t);
  const data = testRepository(t);
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const get = t.mock.method(axios, "get", async (url) => {
    if (url.endsWith("/forecast/daily")) return { data: { list: [{
      dt: Date.parse(day + "T12:00:00Z") / 1000, temp: { min: 11, max: 23 }, weather: [{ description: "clear" }],
    }] } };
    assert.ok(url.endsWith("/events.json"));
    return { data: { _embedded: { events: [{ id: "evt", name: "Fixture exhibition", dates: { start: { localDate: day } } }] } } };
  });
  const send = t.mock.method(axios, "post", async () => ({ data: {
    routes: [{ distanceMeters: 25000, duration: "1200s", polyline: { encodedPolyline: "????" } }],
  } }));
  const api = await listen(t, createApp({ rateStore: async () => 1 }));
  for (const mode of ["direct", "mcp"]) {
    process.env.TRIP_PLANNER_EXECUTION = mode;
    const response = await post(api, "/trip/plan?snapshot=1", {
      ...fictionalItinerary, origin: "Fixture Origin", startDate: day, endDate: day,
      itineraryOptions: { candidates: [{ id: "museum", title: "Fixture museum", kind: "attraction" }] },
    }, bearer());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Trip-Execution-Mode"), mode);
    const { snapshot, snapshotUnavailable } = await response.json();
    assert.ok(snapshot, snapshotUnavailable);
    assert.equal(snapshot.runId, response.headers.get("X-Trip-Run-Id"));
    assert.deepEqual(snapshot.results.itinerary.data.days.map(({ date }) => date), [day]);
    const saved = await post(api, "/itinerary/save-plan", { snapshot, idempotencyKey: randomUUID() }, bearer());
    assert.equal(saved.status, 201, JSON.stringify(await saved.json()));
  }
  assert.equal(data.size, 2);
  assert.equal(get.mock.callCount(), 4);
  assert.equal(send.mock.callCount(), 2);
});

test("valid versioned snapshots can exceed the legacy request size without including raw payloads", async (t) => {
  settings(t);
  const data = testRepository(t);
  const api = await listen(t, createApp());
  const snapshot = createSavedPlanSnapshot(await planningContext());
  snapshot.results.events.data.events = Array.from({ length: 49 }, (_, index) => ({
    id: "fixture-listing-" + index, name: "Fixture event " + index, date: snapshot.request.startDate,
    description: "Fictional listing. ".repeat(28).trimEnd(), source,
  }));
  const input = { snapshot, idempotencyKey: randomUUID() };
  assert.ok(Buffer.byteLength(JSON.stringify(input)) > 32 * 1024);
  assert.equal((await post(api, "/itinerary/save-plan", input, bearer())).status, 201);
  assert.equal(data.size, 1);
});

const mongoBinary = process.env.MAESTROMAP_TEST_MONGOD;
test("isolated local MongoDB arbitrates concurrent saves and uses the deployment projection", { skip: !mongoBinary, timeout: 35000 }, async (t) => {
  settings(t);
  const path = await mkdtemp(join(tmpdir(), "maestromap-phase09-"));
  const port = randomInt(14000, 24000);
  const listener = createServer().listen(port, "127.0.0.1");
  await once(listener, "listening");
  await new Promise((resolve) => listener.close(resolve));
  const db = spawn(mongoBinary, ["--dbpath", path, "--bind_ip", "127.0.0.1", "--port", String(port)], {
    stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  });
  let ready;
  const started = new Promise((resolve) => { ready = resolve; });
  const lines = createInterface({ input: db.stdout });
  let lastLog;
  lines.on("line", (line) => {
    try {
      const entry = JSON.parse(line);
      lastLog = { id: entry.id, message: entry.msg };
      if (entry.msg === "Waiting for connections" && entry.attr?.port === port) ready();
    } catch {
      // Non-JSON startup messages cannot signal MongoDB readiness.
    }
  });
  const stopped = new Promise((resolve) => {
    db.on("error", (error) => resolve(error.code));
    db.on("exit", (code) => resolve(code));
  });
  t.after(async () => {
    await mongoose.disconnect();
    if (db.exitCode === null && db.pid) db.kill();
    await stopped;
    lines.close();
    await rm(path, { recursive: true, force: true });
  });
  let timer;
  try {
    await Promise.race([
      started,
      stopped.then((code) => { throw new Error("Isolated MongoDB exited (" + code + "): " + JSON.stringify(lastLog)); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Isolated MongoDB did not start.")), 20000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  await mongoose.connect("mongodb://127.0.0.1:" + port + "/phase09_fixture", { serverSelectionTimeoutMS: 7000 });
  const quotaA = createUpstreamAdmission();
  const quotaB = createUpstreamAdmission({ collection: mongoose.connection.db.collection("ratebuckets") });
  const [first, second] = await Promise.allSettled([quotaA("openrouteservice", [4, 2, 1]), quotaB("openrouteservice", [4, 2, 1])]);
  const admitted = [first, second].find(({ status }) => status === "fulfilled");
  const rejected = [first, second].find(({ status }) => status === "rejected");
  assert.equal(rejected?.reason.code, "provider_quota_exhausted");
  await admitted.value();
  const release = await quotaB("openrouteservice", [4, 2, 1]);
  await release();
  await assert.rejects(quotaA("openrouteservice", [4, 2, 1]), { code: "provider_quota_exhausted" });
  await mongoose.connection.db.collection("ratebuckets").updateOne({ _id: "upstream:openrouteservice" },
    { $set: { day: new Date(0), minute: new Date(0) } });
  const afterReset = await quotaA("openrouteservice", [1, 2, 1]);
  await afterReset();
  await assert.rejects(quotaB("openrouteservice", [1, 2, 1]), { code: "provider_quota_exhausted" });
  const app = await listen(t, createApp());
  const payload = { idempotencyKey: randomUUID(), snapshot: createSavedPlanSnapshot(await planningContext()) };
  const attempts = await Promise.all([1, 2].map(() => post(app, "/itinerary/save-plan", payload, bearer())));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201]);
  const ids = await Promise.all(attempts.map(async (response) => (await response.json()).id));
  assert.equal(ids[0], ids[1]);
  const { itineraries: [summary] } = await (await fetch(app + "/itinerary/my-trips", { headers: headers() })).json();
  assert.equal(summary.snapshot, undefined);
  assert.equal(summary.saveDigest, undefined);
  const detail = await (await fetch(app + "/itinerary/" + summary._id, { headers: headers() })).json();
  assert.deepEqual(detail.snapshot, payload.snapshot);
  assert.equal(detail.saveDigest, undefined);
});
