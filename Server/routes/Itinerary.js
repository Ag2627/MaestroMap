import express from "express";
import { generateItinerary } from "../agents/Itinerary.js";
import { savedPlanBodyLimit, savedPlanInput } from "../domain/trip/savedPlan.js";
import { savePlan, saveItinerary, getMyTrips, getTripById, deleteTrip } from "../controllers/Itinerary.js";
import { protect } from "../middlewares/authMiddleware.js";
import { requestSchemas as schema, validate } from "../middlewares/validation.js";

export default function itineraryRoutes(limit) {
  const router = express.Router();
  router.use(protect);
  router.post("/generate", limit("provider", (req) => req.user.userid), validate(schema.generate), generateItinerary);
  router.post("/save-plan", express.json({ limit: savedPlanBodyLimit }), validate(savedPlanInput), savePlan);
  router.post("/save", validate(schema.savedTrip), saveItinerary);
  router.get("/my-trips", validate(schema.listTrips, "query"), getMyTrips);
  router.get("/:id", validate(schema.tripId, "params"), getTripById);
  router.delete("/:id", validate(schema.tripId, "params"), deleteTrip);
  return router;
}
