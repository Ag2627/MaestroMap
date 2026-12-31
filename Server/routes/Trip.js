import express from "express";
import { getTopHotelPriceRange } from "../controllers/hotelController.js";
import { fetchCityCode } from "../controllers/cityCodeController.js";
import { compareTripDestinations } from "../controllers/Comparison.js";
import { plannerCapabilities } from "../domain/trip/plannerView.js";
import { orchestrateTrip } from "../controllers/Orchestrator.js";
import { getFlightCost } from "../agents/flightService.js";
import { findBestRoutes } from "../agents/Routes.js";
import { TopPlaces } from "../agents/TopPlaces.js";
import { OpenTripPlaces } from "../agents/OpenTripPlaces.js";
import { GooglePlaces } from "../agents/GooglePlaces.js";
import { authorizePlacePhoto, servePlacePhoto } from "../agents/PlacePhoto.js";
import { TripWeather } from "../controllers/Weather.js";
import { EventsController } from "../controllers/Event.js";
import { planTrip } from "../agents/comparision.js";
import { protect } from "../middlewares/authMiddleware.js";
import { requestSchemas as schema, validate } from "../middlewares/validation.js";

export default function tripRoutes(limit) {
  const router = express.Router();
  router.get("/place-photo", limit("photo"), validate(schema.photo, "query"), authorizePlacePhoto,
    limit("ticket", (req) => req.validated.query.sig.toLowerCase()), servePlacePhoto);

  const userId = (req) => req.user.userid;
  router.post("/compare", protect, validate(schema.destinationComparison), limit("provider", userId, 2), compareTripDestinations);

  router.get("/planner-capabilities", protect, (_req, res) => res.set("Cache-Control", "no-store").json(plannerCapabilities()));
  router.use(protect, limit("provider", userId));
  router.post("/plan", validate(schema.plan), orchestrateTrip);
  router.post("/weather", validate(schema.datedDestination), TripWeather);
  router.post("/events", validate(schema.datedDestination), EventsController);
  router.post("/find", validate(schema.routes), findBestRoutes);
  router.post("/topplaces", validate(schema.topPlaces), TopPlaces);
  router.post("/opentripplaces", validate(schema.openPlaces), OpenTripPlaces);
  router.post("/googleplaces", validate(schema.nearby), GooglePlaces);
  router.post("/city-code", validate(schema.city), fetchCityCode);
  router.post("/top-hotel-price-range", validate(schema.hotel), getTopHotelPriceRange);
  router.post("/plan-trip", validate(schema.compare), planTrip);
  router.post("/test-flight", validate(schema.flight), async (req, res) => {
    const { source, destination } = req.body;
    res.json(await getFlightCost(source, destination, "INR"));
  });
  return router;
}
