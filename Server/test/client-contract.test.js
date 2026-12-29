import assert from "node:assert/strict";
import test from "node:test";
import { apiFetch, SESSION_EXPIRED_EVENT } from "../../Client/src/lib/api.js";
import { insertEvent, setAccessToken } from "../../Client/src/utils/GoogleCalendar.js";

test("protected frontend requests carry the app session and clear it on HTTP 401", async (t) => {
  const storage = new Map([["token", "old-fixture"], ["user", "{}"]]);
  const events = new EventTarget();
  let notified = false;
  events.addEventListener(SESSION_EXPIRED_EVENT, () => { notified = true; });
  const descriptors = ["window", "localStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: (key) => storage.get(key), removeItem: (key) => storage.delete(key) },
  });
  t.after(() => {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const request = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/itinerary/id");
    assert.equal(options.headers.get("Authorization"), "Bearer old-fixture");
    return Response.json({ message: "Sign in to continue." }, { status: 401 });
  });
  await assert.rejects(apiFetch("/itinerary/id", { method: "DELETE" }), { message: "Sign in to continue." });
  assert.equal(request.mock.callCount(), 1);
  assert.equal(storage.has("token"), false);
  assert.equal(storage.has("user"), false);
  assert.equal(notified, true);
});

test("Calendar insertion rejects failed HTTP responses and unconfirmed creates", async (t) => {
  setAccessToken("calendar-fixture");
  t.after(() => setAccessToken(null));
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "provider diagnostic" }, { status: 403 }));
  await assert.rejects(insertEvent("calendar-id", {}), { message: "Google Calendar request failed (HTTP 403)." });
  fetch.mock.mockImplementation(async () => Response.json({}));
  await assert.rejects(insertEvent("calendar-id", {}), { message: "Google Calendar did not confirm the event was created." });
  fetch.mock.mockImplementation(async () => Response.json({ id: "event-fixture" }));
  assert.deepEqual(await insertEvent("calendar-id", {}), { id: "event-fixture" });
});
