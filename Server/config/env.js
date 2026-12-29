import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// Local MCP receives only the configuration explicitly provided by its launcher.
if (process.env.MAESTROMAP_MCP_STDIO !== "1") {
  dotenv.config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });
}

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function readEnv(name, env = process.env) {
  const value = env[name]?.trim();
  return value && !/^<[^>]+>$/.test(value) ? value : undefined;
}

export function requireEnv(names, env = process.env) {
  const values = Object.fromEntries(names.map((name) => [name, readEnv(name, env)]));
  const missing = names.filter((name) => !values[name]);
  if (missing.length) {
    throw new ConfigurationError(`Missing configuration: ${missing.join(", ")}.`);
  }
  return values;
}

export function readCoreConfig(env = process.env) {
  const { MONGO_URI, JWT_SECRET } = requireEnv(["MONGO_URI", "JWT_SECRET"], env);
  if (!/^mongodb(?:\+srv)?:\/\/[^/\s]+/.test(MONGO_URI)) {
    throw new ConfigurationError("MONGO_URI must be a MongoDB connection string.");
  }
  return { mongoUri: MONGO_URI, jwtSecret: JWT_SECRET };
}

export function readTripPlannerExecution(env = process.env) {
  const value = env.TRIP_PLANNER_EXECUTION?.trim() || "direct";
  if (value !== "direct" && value !== "mcp") {
    throw new ConfigurationError("TRIP_PLANNER_EXECUTION must be direct or mcp.");
  }
  return value;
}

export function readLocalPort(env = process.env) {
  const value = readEnv("PORT", env) || "5000";
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new ConfigurationError("PORT must be an integer between 1 and 65535.");
  }
  return port;
}
