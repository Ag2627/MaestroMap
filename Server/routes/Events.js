import express from "express";
import { findEvents } from "../models/findEvents.js";
import { requestSchemas as schema, validate } from "../middlewares/validation.js";
import { ApiError } from "../utils/apiError.js";

export default function eventRoutes(limit) {
  const router = express.Router();
  router.get("/events", limit("public"), validate(schema.events, "query"), async (req, res) => {
    const events = await findEvents(req.validated.query);
    res.json({ success: true, data: events });
  });
  router.post("/", (req, res, next) => {
    res.set("Allow", "OPTIONS");
    next(new ApiError(405, "method_not_allowed", "Event creation is unavailable through this API."));
  });
  return router;
}
