import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { bearer, setEnv, signingFixture } from "../test-support/http.js";

function mockEnv(t, names, value) {
  for (const name of names) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

test("optional provider settings fail safely without making upstream calls", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture });
  mockEnv(t, [
    "GOOGLE_MAPS_API_KEY", "GEMINI_API_KEY", "OPENWEATHER_API_KEY", "OPENTRIP_API_KEY",
    "AMADEUS_CLIENT_ID", "AMADEUS_CLIENT_SECRET", "TRAVELPAYOUTS_TOKEN", "EMAIL_USER", "EMAIL_PASS", "FRONTEND_URL",
  ]);
  const get = t.mock.method(axios, "get", async () => { throw new Error("Unexpected provider request"); });
  const post = t.mock.method(axios, "post", async () => { throw new Error("Unexpected provider request"); });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const cases = [
    ["/trip/find", { origin: "A", destination: "B", travelMode: "DRIVE" }, "GOOGLE_MAPS_API_KEY"],
    ["/trip/opentripplaces", { destination: { lat: 1, lon: 1 } }, "OPENTRIP_API_KEY"],
    ["/itinerary/generate", { destination: { name: "B", lat: 1, lng: 1 }, days: 2 }, "GEMINI_API_KEY"],
    ["/trip/city-code", { city: "B" }, "AMADEUS_CLIENT_SECRET"],
    ["/trip/top-hotel-price-range", { cityCode: "AAA", checkInDate: "2027-01-01", checkOutDate: "2027-01-02" }, "AMADEUS_CLIENT_ID"],
    ["/trip/test-flight", { source: "AAA", destination: "BBB" }, "TRAVELPAYOUTS_TOKEN"],
    ["/auth/signup", { fullname: "Test User", email: "user@example.com", password: "test-password" }, "EMAIL_PASS"],
  ];
  for (const [path, body, missing] of cases) {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: bearer() },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 503, path);
    assert.match((await response.json()).message, new RegExp(missing));
  }
  const weather = await fetch(base + "/trip/weather", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: bearer() },
    body: JSON.stringify({ destination: "B", startDate: "2027-01-01", endDate: "2027-01-02" }),
  });
  assert.equal((await weather.json()).tripPlan.weather.status, "error");
  assert.equal(get.mock.callCount(), 0);
  assert.equal(post.mock.callCount(), 0);
  assert.equal((await fetch(base + "/unknown")).status, 404);
});

test("Places photo payloads and proxy responses keep the server key private", async (t) => {
  const fixtureKey = "test-provider-value";
  const photoBytes = Buffer.from([255, 216, 255, 217]);
  setEnv(t, { JWT_SECRET: signingFixture });
  mockEnv(t, ["GOOGLE_MAPS_API_KEY"], fixtureKey);
  const upstream = t.mock.method(axios, "get", async (url, options) => {
    if (url.endsWith("/nearbysearch/json")) {
      assert.equal(options.params.key, fixtureKey);
      return { data: { results: [{
        name: "Museum", rating: 4, user_ratings_total: 30, photos: [{ photo_reference: "opaque-test-ref" }],
      }] } };
    }
    if (url.endsWith("/place/photo")) {
      assert.equal(options.params.key, fixtureKey);
      return { status: 302, headers: { location: "https://example.googleusercontent.com/content" } };
    }
    assert.equal(url, "https://example.googleusercontent.com/content");
    assert.equal(options.params, undefined);
    return { status: 200, headers: { "content-type": "image/jpeg" }, data: photoBytes };
  });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await fetch(base + "/trip/googleplaces", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: bearer() },
    body: JSON.stringify({ destination: { lat: 1, lon: 1 } }),
  });
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.ok(!body.includes(fixtureKey));
  const [{ photo }] = JSON.parse(body);
  assert.match(photo, /^\/trip\/place-photo\?ref=opaque-test-ref&exp=\d+&sig=[a-f0-9]{64}$/);

  assert.equal((await fetch(base + photo.replace("opaque-test-ref", "different-ref"))).status, 403);
  const image = await fetch(base + photo);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Location"), null);
  assert.equal(image.headers.get("Content-Type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), photoBytes);
  assert.equal((await fetch(base + "/trip/place-photo?ref=https%3A%2F%2Fexample.com")).status, 400);
  assert.equal(upstream.mock.callCount(), 3);
});

test("request-time readiness errors produce a generic 503", async (t) => {
  const base = await listen(t, createApp({
    ensureReady: async () => { throw new Error("test database readiness error"); },
  }));
  const response = await fetch(base + "/trip/weather");
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, "service_unavailable");
  assert.equal(body.message, "MaestroMap is unavailable. Check server configuration and database connectivity.");
});
