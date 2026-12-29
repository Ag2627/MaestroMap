import express from "express";
import Event from "../models/Event.js";
import { findEvents } from "../models/findEvents.js";

const router = express.Router();

router.get("/events", async (req, res, next) => {
  try {
    const events = await findEvents(req.query);
    res.status(200).json({ success: true, data: events });
  } catch (error) {
    next(error);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const newEvent = new Event(req.body);
    await newEvent.save();
    res.status(201).json({ success: true, data: newEvent });
  } catch (error) {
    if (error.name === "ValidationError") {
      return res.status(400).json({ success: false, error: "Invalid event." });
    }
    next(error);
  }
});

export default router;
