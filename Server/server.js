import { createApp } from "./app.js";
import connectDB from "./config/db.js";
import { readCoreConfig, readTripPlannerExecution } from "./config/env.js";

export default createApp({
  ensureReady: () => {
    readTripPlannerExecution();
    return connectDB(readCoreConfig().mongoUri);
  },
});
