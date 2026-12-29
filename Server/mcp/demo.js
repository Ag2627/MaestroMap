import { connectTravelClient, TravelMcpError } from "./client.js";

const destination = { name: "Fixture City", coordinates: { latitude: 0, longitude: 0 } };
const dates = { destination, startDate: "2030-01-03", endDate: "2030-01-04", timeZone: "UTC" };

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
    ]) {
      const { result, isError } = await client.callTool(tool, args);
      if (isError) throw new TravelMcpError("unexpected_fixture_failure", "A valid fixture request failed.");
      console.log("Fixture result", tool, JSON.stringify({
        status: result.status, sources: result.sources.map(({ provider, dataset }) => ({ provider, dataset })),
        data: result.data,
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
