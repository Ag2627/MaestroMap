import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import nodemailer from "nodemailer";
import { createApp } from "../app.js";
import User from "../models/User.js";
import { hashPassword } from "../utils/hashPassword.js";
import { listen, post, setEnv, signingFixture, userA } from "../test-support/http.js";

test("signup never overwrites an unverified account and stores only a digest on resend", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, EMAIL_USER: "test@example.com", EMAIL_PASS: "smtp-fixture", FRONTEND_URL: "https://example.com" });
  const data = { _id: userA, email: "user@example.com", fullname: "Original", password: await hashPassword("original-password"), isVerified: false };
  t.mock.method(User, "findOne", async ({ email }) => {
    assert.equal(email, data.email);
    return data;
  });
  let token;
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail: async ({ html }) => { token = /[?]token=([a-f0-9]{64})/.exec(html)?.[1]; },
  }));
  const update = t.mock.method(User, "findOneAndUpdate", async (filter, changes) => {
    assert.deepEqual(filter, { _id: userA, isVerified: false, password: data.password });
    assert.equal(changes.$unset.verificationToken, 1);
    return data;
  });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const untrusted = await post(base, "/auth/signup", { fullname: "Changed", email: "USER@example.com", password: "different-password" });
  assert.equal(untrusted.status, 202);
  assert.equal(update.mock.callCount(), 0);
  const resend = await post(base, "/auth/signup", { fullname: "Changed", email: data.email, password: "original-password" });
  assert.equal(resend.status, 202);
  assert.deepEqual(await untrusted.json(), await resend.json());
  assert.equal(update.mock.callCount(), 1);
  const { $set } = update.mock.calls[0].arguments[1];
  assert.ok(token);
  assert.equal($set.verificationTokenHash, createHash("sha256").update(token).digest("hex"));
  assert.ok($set.verificationTokenExpiresAt > new Date());
  assert.equal($set.password, undefined);
  assert.equal($set.fullname, undefined);
});

test("verification rejects expired and legacy plaintext tokens and consumes valid tokens once", async (t) => {
  const token = "a".repeat(64);
  const hash = createHash("sha256").update(token).digest("hex");
  const account = { hash, expires: new Date(Date.now() - 6000), verified: false };
  const update = t.mock.method(User, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.verificationTokenHash, hash);
    assert.equal(filter.verificationToken, undefined);
    assert.equal(filter.isVerified, false);
    if (account.verified || !account.hash || account.expires <= filter.verificationTokenExpiresAt.$gt) return null;
    assert.deepEqual(update.$unset, { verificationToken: 1, verificationTokenHash: 1, verificationTokenExpiresAt: 1 });
    account.verified = update.$set.isVerified;
    return { _id: userA };
  });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const url = base + "/auth/verify-email?token=" + token;
  assert.equal((await fetch(url)).status, 400);
  account.hash = null;
  account.expires = new Date(Date.now() + 60000);
  assert.equal((await fetch(url)).status, 400);
  account.hash = hash;
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(url)).status, 400);
  assert.equal(update.mock.callCount(), 4);
});

test("bad passwords, unknown accounts and unverified accounts share one signin error", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture });
  const password = await hashPassword("correct-password");
  t.mock.method(User, "findOne", async ({ email }) => {
    if (email === "verified@example.com") return { _id: userA, email, password, isVerified: true };
    if (email === "unverified@example.com") return { _id: userA, email, password, isVerified: false };
    return null;
  });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const absent = await post(base, "/auth/signin", { email: "unknown@example.com", password: "correct-password" });
  const wrong = await post(base, "/auth/signin", { email: "verified@example.com", password: "wrong-password" });
  const pending = await post(base, "/auth/signin", { email: "unverified@example.com", password: "correct-password" });
  for (const response of [absent, wrong, pending]) assert.equal(response.status, 401);
  const expected = await absent.json();
  assert.deepEqual(await wrong.json(), expected);
  assert.deepEqual(await pending.json(), expected);
  const valid = await post(base, "/auth/signin", { email: "verified@example.com", password: "correct-password" });
  const issued = await valid.json();
  assert.equal(valid.status, 200);
  assert.equal(issued.user.id, userA);
  const response = await fetch(base + "/itinerary/bad-id", { headers: { Authorization: "Bearer " + issued.token } });
  assert.equal(response.status, 400);
});
