import { createHash } from "node:crypto";
import { restrictedActivity, retainSnapshotEvidence, savedPlanVersion } from "../domain/trip/savedPlan.js";
import Itinerary from "../models/Itinerary.js";
import { ApiError } from "../utils/apiError.js";

export async function saveItinerary(req, res) {
  const { destinationName, itineraryData } = req.body;
  const visitFields = ["morning_visits", "afternoon_visits", "morning_experience", "afternoon_indulgence"];
  const days = itineraryData.map((day) => ({ ...day, ...Object.fromEntries(visitFields
    .filter((field) => Array.isArray(day[field])).map((field) => [field, day[field].filter((activity) => !restrictedActivity(activity))])) }));
  const saved = await Itinerary.create({ user: req.user.userid, destinationName, itineraryData: days });
  res.status(201).json({ message: "Itinerary saved successfully!", id: saved._id });
}

const canonicalKeys = (_key, value) => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value;
const digest = (value) => createHash("sha256").update(value).digest("hex");

export async function savePlan(req, res) {
  const { idempotencyKey } = req.body;
  const snapshot = retainSnapshotEvidence(req.body.snapshot);
  const user = req.user.userid;
  const _id = digest(JSON.stringify(["maestromap-saved-plan", user, idempotencyKey])).slice(0, 24);
  const saveDigest = digest(JSON.stringify(snapshot, canonicalKeys));
  const { origin, destination, startDate, endDate } = snapshot.request;
  try {
    await Itinerary.create({
      _id, user, schemaVersion: savedPlanVersion, snapshot, snapshotProvenance: "client_submitted_snapshot",
      saveDigest, destinationName: destination.name, originName: origin?.name, startDate, endDate, updatedAt: new Date(),
    });
    return res.status(201).json({ id: _id, schemaVersion: savedPlanVersion, reused: false });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const existing = await Itinerary.findOne({ _id, user }).select("+saveDigest");
    if (!existing || existing.saveDigest !== saveDigest) {
      throw new ApiError(409, "save_key_conflict", "This save key is already in use. Use a new key for a new trip.");
    }
    res.json({ id: _id, schemaVersion: savedPlanVersion, reused: true });
  }
}

export async function getMyTrips(req, res) {
  const { limit, offset } = req.validated.query;
  const itineraries = await Itinerary.find({ user: req.user.userid })
    .select("-snapshot").sort({ createdAt: -1, _id: -1 }).skip(offset).limit(limit);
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
