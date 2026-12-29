import { ConfigurationError, requireEnv } from "../config/env.js";
import axios from "axios";

export const mapAgent = async (origin, destination, travelMode = "DRIVE") => {
    if (!origin || !destination) {
        return { agent: "MapsAgent", status: "error", error_message: "Origin and destination required" };
    }

    try {
        const { GOOGLE_MAPS_API_KEY } = requireEnv(["GOOGLE_MAPS_API_KEY"]);
        const response = await axios.post(
            "https://routes.googleapis.com/directions/v2:computeRoutes",
            {
                origin: { address: origin },
                destination: { address: destination },
                travelMode,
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

        // Return MCP-style object
        return { agent: "MapsAgent", status: "success", data: { routes: response.data.routes || [] } };
    } catch (error) {
        return { agent: "MapsAgent", status: "error", error_message: error instanceof ConfigurationError ? error.message : "Routing provider unavailable." };
    }
};
