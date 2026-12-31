import { readUpstreamLimits } from "./config/providers.js";
import { createApp } from "./app.js";
import connectDB from "./config/db.js";
import { readCoreConfig, readTripPlannerExecution } from "./config/env.js";

export default createApp({
  ensureReady: () => {
    readTripPlannerExecution();
    readUpstreamLimits();
    return connectDB(readCoreConfig().mongoUri);
  },
});
