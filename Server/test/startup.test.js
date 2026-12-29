import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import mongoose from "mongoose";
import { createDatabaseConnector } from "../config/db.js";
import { startLocalApp } from "../config/startup.js";
import serverlessApp from "../server.js";

const env = {
  PORT: "5100",
  MONGO_URI: "mongodb://127.0.0.1/maestromap-test",
  JWT_SECRET: "test-signing-value",
};

test("the serverless entry is importable without a MongoDB connection", () => {
  assert.equal(typeof serverlessApp, "function");
  assert.equal(mongoose.connection.readyState, 0);
});

test("local startup listens only after the database connection finishes", async () => {
  const server = new EventEmitter();
  let onConnected;
  let listened = false;
  const start = startLocalApp({
    listen(port) {
      assert.equal(port, 5100);
      listened = true;
      queueMicrotask(() => server.emit("listening"));
      return server;
    },
  }, {
    env,
    connect(uri) {
      assert.equal(uri, env.MONGO_URI);
      return new Promise((resolve) => { onConnected = resolve; });
    },
  });
  assert.equal(listened, false);
  onConnected();
  assert.equal(await start, server);
  assert.equal(listened, true);
});

test("configuration and database failures keep the local listener closed", async () => {
  const app = { listen: () => assert.fail("Started an HTTP listener") };
  await assert.rejects(startLocalApp(app, {
    env: {},
    connect: () => assert.fail("Connected with missing core configuration"),
  }), { name: "ConfigurationError" });

  await assert.rejects(startLocalApp(app, {
    env,
    connect: () => Promise.reject(new Error("database down")),
  }), { message: "database down" });
});

test("concurrent requests share a connection and a failed attempt is retryable", async () => {
  const database = {
    connection: { readyState: 0 },
    attempts: 0,
    async connect(uri, options) {
      assert.equal(uri, env.MONGO_URI);
      assert.equal(options.serverSelectionTimeoutMS, 5000);
      this.attempts += 1;
      if (this.attempts === 1) throw new Error("private connection detail");
      this.connection.readyState = 1;
    },
  };
  const connect = createDatabaseConnector(database);
  const first = connect(env.MONGO_URI);
  assert.equal(connect(env.MONGO_URI), first);
  await assert.rejects(first, { message: "MongoDB connection failed. Check MONGO_URI and database availability." });
  await connect(env.MONGO_URI);
  await connect(env.MONGO_URI);
  assert.equal(database.attempts, 2);
});
