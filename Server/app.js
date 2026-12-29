import express from "express";
import cors from "cors";
import authRoutes from "./routes/User.js";
import tripRoutes from "./routes/Trip.js";
import itineraryRoutes from "./routes/Itinerary.js";
import eventRoutes from "./routes/Events.js";
import errorHandler from "./middlewares/errorHandler.js";
import { readEnv } from "./config/env.js";

export function createApp({ ensureReady } = {}) {
  const app = express();
  const origins = [
    "http://localhost:5173",
    "https://maestro-map.vercel.app",
    "https://maestromap.vercel.app",
  ];
  const frontendUrl = readEnv("FRONTEND_URL");
  if (frontendUrl) origins.push(frontendUrl.replace(/\/+$/, ""));

  app.use(cors({
    origin: origins,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
    credentials: true,
  }));

  if (ensureReady) {
    app.use(async (req, res, next) => {
      try {
        await ensureReady();
        next();
      } catch (error) {
        console.error(error.message);
        res.status(503).json({ message: "MaestroMap is unavailable. Check server configuration and database connectivity." });
      }
    });
  }

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use("/auth", authRoutes);
  app.use("/trip", tripRoutes);
  app.use("/itinerary", itineraryRoutes);
  app.use("/myApi", eventRoutes);
  app.use(errorHandler);

  return app;
}

export default createApp();
