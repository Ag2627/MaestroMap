import Itinerary from "../models/Itinerary.js";
import { ApiError } from "../utils/apiError.js";

export async function saveItinerary(req, res) {
  const { destinationName, itineraryData } = req.body;
  await Itinerary.create({ user: req.user.userid, destinationName, itineraryData });
  res.status(201).json({ message: "Itinerary saved successfully!" });
}

export async function getMyTrips(req, res) {
  const { limit, offset } = req.validated.query;
  const itineraries = await Itinerary.find({ user: req.user.userid })
    .sort({ createdAt: -1, _id: -1 }).skip(offset).limit(limit);
  res.json({ itineraries });
}

export async function getTripById(req, res) {
  const itinerary = await Itinerary.findOne({ _id: req.validated.params.id, user: req.user.userid });
  if (!itinerary) throw new ApiError(404, "trip_not_found", "Trip not found.");
  res.json(itinerary);
}

export async function deleteTrip(req, res) {
  const trip = await Itinerary.findOneAndDelete({ _id: req.validated.params.id, user: req.user.userid });
  if (!trip) throw new ApiError(404, "trip_not_found", "Trip not found.");
  res.json({ message: "Trip deleted successfully." });
}
