import { once } from "node:events";
import jwt from "jsonwebtoken";

export const signingFixture = "unit-test-signing-fixture";
export const userA = "65a000000000000000000001";
export const userB = "65a000000000000000000002";

export function bearer(id = userA, seconds = 300) {
  return `Bearer ${jwt.sign({ userid: id, email: "user@example.com" }, signingFixture, { expiresIn: seconds })}`;
}

export function setEnv(t, settings) {
  for (const [name, value] of Object.entries(settings)) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = String(value);
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

export async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

export function post(base, path, body, authorization) {
  return fetch(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}
