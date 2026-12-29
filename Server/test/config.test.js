import assert from "node:assert/strict";
import test from "node:test";
import { ConfigurationError, readCoreConfig, readEnv, readLocalPort, requireEnv } from "../config/env.js";

test("core validation requires MongoDB and JWT settings without requiring providers", () => {
  assert.deepEqual(readCoreConfig({
    MONGO_URI: "mongodb://127.0.0.1/maestromap-test",
    JWT_SECRET: "test-signing-value",
  }), {
    mongoUri: "mongodb://127.0.0.1/maestromap-test",
    jwtSecret: "test-signing-value",
  });
  assert.throws(() => readCoreConfig({ MONGO_URI: "  ", JWT_SECRET: "<replace>" }), {
    name: "ConfigurationError",
    message: "Missing configuration: MONGO_URI, JWT_SECRET.",
  });
});

test("configuration errors name settings without exposing their values", () => {
  assert.throws(() => readCoreConfig({ MONGO_URI: "invalid-private-value", JWT_SECRET: "test-signing-value" }), {
    name: "ConfigurationError",
    message: "MONGO_URI must be a MongoDB connection string.",
  });
  assert.equal(readEnv("GEMINI_API_KEY", { GEMINI_API_KEY: "<gemini-key>" }), undefined);
  assert.throws(() => requireEnv(["AMADEUS_CLIENT_ID", "AMADEUS_CLIENT_SECRET"], {
    AMADEUS_CLIENT_ID: "test-id",
  }), { message: "Missing configuration: AMADEUS_CLIENT_SECRET." });
});

test("local port defaults to 5000 and rejects invalid port settings", () => {
  assert.equal(readLocalPort({}), 5000);
  assert.equal(readLocalPort({ PORT: "<local-port>" }), 5000);
  assert.equal(readLocalPort({ PORT: "5200" }), 5200);
  for (const PORT of ["0", "65536", "123.5", "123junk", "1e3"]) {
    assert.throws(() => readLocalPort({ PORT }), ConfigurationError);
  }
});
