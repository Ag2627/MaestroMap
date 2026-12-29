import { ConfigurationError, requireEnv } from "../config/env.js";
import axios from "axios";

export const findBestRoutes = async (req, res) => {
    const { origin, destination, travelMode } = req.body;

    if (!origin || !destination || !travelMode) {
        return res.status(400).json({ msg: "Origin, destination, and travelMode are required" });
    }

    try {
        const { GOOGLE_MAPS_API_KEY } = requireEnv(["GOOGLE_MAPS_API_KEY"]);
        const response = await axios.post(
            "https://routes.googleapis.com/directions/v2:computeRoutes",
            {
                origin: { address: origin },
                destination: { address: destination },
                travelMode: travelMode,
                computeAlternativeRoutes: true,
            },
            {
                headers: {
                    "Content-Type": "application/json",
                    "X-Goog-Api-Key": GOOGLE_MAPS_API_KEY,
                    "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description",
                },
            }
        );
        res.status(200).json(response.data);
    } catch (error) {
        if (error instanceof ConfigurationError) throw error;
        console.error("Google Routes API error.");
        res.status(500).json({ msg: "Server error while fetching routes" });
    }
};