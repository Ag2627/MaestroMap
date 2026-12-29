import { createApp } from "./app.js";
import connectDB from "./config/db.js";
import { readCoreConfig } from "./config/env.js";

export default createApp({
  ensureReady: () => connectDB(readCoreConfig().mongoUri),
});
