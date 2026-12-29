import { connectTravelClient, TravelMcpError } from "./client.js";
import { fictionalItinerary } from "./itineraryFixture.js";

const destination = { name: "Fixture City", coordinates: { latitude: 0, longitude: 0 } };
const dates = { destination, startDate: "2030-01-03", endDate: "2030-01-04", timeZone: "UTC" };

const fictionalBudget = {
  startDate: dates.startDate, endDate: dates.endDate, travellerCount: 2, currency: "INR",
  transportModes: ["TRANSIT"], totalBudget: { amountMinor: 500000 },
  budgetOptions: {
    journeyDirection: "one_way",
    transport: [
      { id: "express", label: "Fixture express rail", durationSeconds: 7200, amountMinor: 90000 },
      { id: "regional", label: "Fixture regional rail", durationSeconds: 10800, amountMinor: 50000 },
    ].map(({ amountMinor, ...option }) => ({ ...option, mode: "TRANSIT", direction: "one_way", departureDate: dates.startDate,
      price: { amountMinor, currency: "INR", scope: "per_traveller" } })),
    accommodation: [
      { id: "hotel", label: "Fixture hotel", amountMinor: 300000 },
      { id: "guesthouse", label: "Fixture guesthouse", amountMinor: 180000 },
    ].map(({ amountMinor, ...option }) => ({ ...option, checkIn: dates.startDate, checkOut: dates.endDate,
      rooms: 1, occupancyPerRoom: 2, taxesIncluded: true, price: { amountMinor, currency: "INR", scope: "per_room_per_night" } })),
    expenses: ["local_transport", "food", "activities", "other"].map((category, index) => ({
      category, price: { amountMinor: [20000, 60000, 10000, 0][index], currency: "INR", scope: "party" },
    })),
  },
};

async function demo() {
  console.log("MaestroMap offline MCP demonstration. All travel data is fictional fixture data.");
  const client = await connectTravelClient();
  try {
    console.log(`Connected over stdio. Protocol ${client.protocolVersion} (${client.protocolEra}).`);
    const { tools } = await client.listTools();
    for (const { name, inputSchema, outputSchema } of tools) {
      console.log(`Discovered ${name}`);
      console.log("  input", JSON.stringify(inputSchema));
      console.log("  output", JSON.stringify(outputSchema));
    }
    for (const [tool, args] of [
      ["get_weather", dates],
      ["get_routes", { origin: "Fixture Origin", destination, transportMode: "WALK" }],
      ["get_events", dates],
      ["optimise_budget", fictionalBudget],
      ["generate_itinerary", fictionalItinerary],
    ]) {
      const { result, isError } = await client.callTool(tool, args);
      if (isError) throw new TravelMcpError("unexpected_fixture_failure", "A valid fixture request failed.");
      console.log("Fixture result", tool, JSON.stringify({
        status: result.status, sources: result.sources.map(({ provider, dataset }) => ({ provider, dataset })),
        data: tool === "optimise_budget" ? {
          recommendationId: result.data.details.recommendationId, savingsMinor: result.data.details.savingsMinor,
          candidates: result.data.details.candidates.map(({ id, totalMinor, feasibility }) => ({ id, totalMinor, feasibility })),
        } : tool === "generate_itinerary" ? {
          days: result.data.days.map(({ date, weather, activities }) => ({
            date, weather, activities: activities.map(({ title, schedule }) => ({ title, schedule })),
          })),
          transport: result.data.details.transport, budget: result.data.details.budget,
          unscheduled: result.data.details.unscheduled,
        } : result.data,
      }));
    }
    try {
      await client.callTool("get_weather", { ...dates, endDate: "2030-01-01" });
      throw new TravelMcpError("expected_rejection", "The invalid fixture request should have been rejected.");
    } catch (error) {
      if (error.code !== "tool_error") throw error;
      console.log("Rejected reversed date range (tool_error).");
    }
  } finally {
    await client.close();
  }
  console.log("Closed stdio connection.");
}

demo().catch((error) => {
  console.error(error instanceof TravelMcpError ? error.message : "The MCP demonstration failed.");
  process.exitCode = 1;
});
