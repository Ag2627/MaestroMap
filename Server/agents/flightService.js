import { requireEnv } from "../config/env.js";
import axios from "axios";


export const getFlightCost = async (origin, destination, currency = "INR") => {
  const { TRAVELPAYOUTS_TOKEN } = requireEnv(["TRAVELPAYOUTS_TOKEN"]);
  try {
    const response = await axios.get(
      "https://api.travelpayouts.com/v1/prices/cheap",
      {
        params: {
          origin,        // e.g. "DEL"
          destination,   // e.g. "BOM"
          currency,      // INR, USD etc.
          token: TRAVELPAYOUTS_TOKEN, // 👈 required
        },
      }
    );

    const data = response.data.data;

    if (!data || !data[destination]) {
      return { price: 0, info: "No flights found" };
    }

    const flights = Object.values(data[destination]);
    const cheapest = flights.reduce((prev, curr) =>
      prev.price < curr.price ? prev : curr
    );

    return {
      price: cheapest.price,
      origin,
      destination,
      airline: cheapest.airline || "Unknown",
      departureDate: cheapest.departure_at || "Unknown",
    };
  } catch (err) {
    console.error("Error fetching flights.");
    return { price: 0, info: "Error fetching flights" };
  }
};
