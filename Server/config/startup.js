import { readUpstreamLimits } from "./providers.js";
import { readRatePolicies } from "./protection.js";
import connectDB from "./db.js";
import { ConfigurationError, readCoreConfig, readLocalPort, readTripPlannerExecution } from "./env.js";

export async function startLocalApp(app, { connect = connectDB, env = process.env } = {}) {
  const port = readLocalPort(env);
  readRatePolicies(env);
  readUpstreamLimits(env);
  readTripPlannerExecution(env);
  const { mongoUri } = readCoreConfig(env);
  await connect(mongoUri);

  return new Promise((resolve, reject) => {
    const server = app.listen(port);
    const onError = (error) => {
      reject(new ConfigurationError(`Could not listen on port ${port} (${error.code || "listen error"}).`));
    };
    server.once("error", onError);
    server.once("listening", () => {
      server.removeListener("error", onError);
      resolve(server);
    });
  });
}
