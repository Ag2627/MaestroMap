import mongoose from "mongoose";
import app from "./app.js";
import { startLocalApp } from "./config/startup.js";

try {
  const server = await startLocalApp(app);
  console.log(`MaestroMap server listening on port ${server.address().port}`);
} catch (error) {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
}
