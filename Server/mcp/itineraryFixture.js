import { getBudget } from "../agents/Budget.js";
import { getItinerary } from "../agents/ItineraryPlanner.js";

const stamp = "2030-01-02T12:00:00.000Z";
const source = { provider: "MaestroMap offline fixture", dataset: "fictional_itinerary_evidence", collectedAt: stamp };
const startDate = "2030-01-03";
const endDate = "2030-01-04";
const currency = "INR";
const totalBudget = { amountMinor: 500000 };
const amount = (amountMinor, scope = "party") => ({ amountMinor, currency, scope });
const result = (agent, data) => ({ agent, status: "success", collectedAt: stamp, sources: [source], data });

export const fictionalItinerary = {
  destination: { name: "Fixture City", coordinates: { latitude: 0, longitude: 0 } },
  startDate, endDate, timeZone: "UTC", travellerCount: 2, currency, totalBudget,
  itineraryOptions: {
    journey: { outboundDepartureAt: startDate + "T08:00:00.000Z" },
    candidates: [
      { id: "museum", title: "Fixture museum", kind: "attraction", setting: "indoor", price: amount(0), visitDate: startDate },
      { id: "garden", title: "Fixture garden", kind: "attraction", setting: "outdoor", price: amount(0) },
      { id: "expensive", title: "Fixture premium workshop", kind: "attraction", setting: "indoor", price: amount(200000) },
    ],
  },
};

export async function fixtureItinerary(input, { signal }) {
  const maps = result("maps", { alternatives: [{
    id: "fixture-drive", transportMode: "DRIVE", distanceMeters: 120000, durationSeconds: 10800, availability: "available", source,
  }] });
  const budget = getBudget({
    startDate, endDate, travellerCount: 2, currency, totalBudget, transportModes: ["DRIVE"],
    budgetOptions: {
      journeyDirection: "one_way",
      driving: { currency, fuelMinorPerLitre: 10000, mileageMetresPerLitre: 20000, vehicles: 1, additionalMinorPerVehicleJourney: 0 },
      accommodation: [{
        id: "fixture-stay", label: "Fixture guesthouse", checkIn: startDate, checkOut: endDate,
        rooms: 1, occupancyPerRoom: 2, taxesIncluded: true, price: amount(180000, "per_room_per_night"),
      }],
      expenses: ["local_transport", "food", "activities", "other"].map((category, index) => ({
        category, price: amount([20000, 60000, 10000, 0][index]),
      })),
    },
  }, { mapsResult: maps, now: () => Date.parse(stamp), signal });
  const weather = result("weather", { days: [startDate, endDate].map((date, index) => ({
    date, kind: "forecast", temperatureMinC: 12, temperatureMaxC: 20,
    forecastForAt: date + "T10:00:00.000Z", description: index === 0 ? "Fixture rain showers" : "Fixture clear skies",
  })) });
  const events = result("events", { events: [{
    name: "Fixture concert", id: "fixture-concert", date: startDate,
    startsAt: startDate + "T16:00:00.000Z", endsAt: startDate + "T17:00:00.000Z", source,
  }] });
  return getItinerary(input, {
    results: { maps, budget, weather, events }, needsJourney: true, signal,
    discoveryWarnings: ["Fictional fixture weather, route, events and prices. No live services were contacted."],
    now: () => Date.parse(stamp),
  });
}
