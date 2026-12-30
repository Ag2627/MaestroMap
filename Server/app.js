import express from "express";
import cors from "cors";
import userRoutes from "./routes/User.js";
import tripRoutes from "./routes/Trip.js";
import itineraryRoutes from "./routes/Itinerary.js";
import eventRoutes from "./routes/Events.js";
import errorHandler from "./middlewares/errorHandler.js";
import { sendError } from "./utils/apiError.js";
import { createRateLimiter } from "./middlewares/rateLimit.js";
import { readEnv } from "./config/env.js";
import { tripExecutionHeaders } from "./controllers/Orchestrator.js";

export function createApp({ ensureReady, rateStore, rateClock, ratePolicies } = {}) {
  const app = express();
  const limit = createRateLimiter(ratePolicies, { consume: rateStore, now: rateClock });
  app.disable("x-powered-by");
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
    exposedHeaders: ["Retry-After", ...Object.values(tripExecutionHeaders)],
  }));

  if (ensureReady) {
    app.use(async (req, res, next) => {
      try {
        await ensureReady();
        next();
      } catch {
        console.error("Application readiness check failed.");
        sendError(res, 503, "service_unavailable", "MaestroMap is unavailable. Check server configuration and database connectivity.");
      }
    });
  }

  app.use("/auth", limit("auth"));
  const json = express.json({ limit: "32kb" });
  app.use((req, res, next) => {
    // The authenticated versioned save route applies its own bounded JSON parser.
    if (req.method === "POST" && /^\/itinerary\/save-plan\/?$/i.test(req.path)) return next();
    return json(req, res, next);
  });
  app.use(express.urlencoded({ extended: false, limit: "32kb", parameterLimit: 30 }));
  app.use("/auth", userRoutes(limit));
  app.use("/trip", tripRoutes(limit));
  app.use("/itinerary", itineraryRoutes(limit));
  app.use("/myApi", eventRoutes(limit));
  app.use((req, res) => sendError(res, 404, "not_found", "Endpoint not found."));
  app.use(errorHandler);

  return app;
}

export default createApp();
