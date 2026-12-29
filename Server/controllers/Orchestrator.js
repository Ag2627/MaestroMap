import weatherAgent from "../agents/Weather.js";
import eventAgent from "../agents/Events.js";
import { mapAgent } from "../agents/MapAgent.js";
import { agentHttpStatus, providerDeadline } from "../utils/providerHttp.js";
import { sendError } from "../utils/apiError.js";

export async function orchestrateTrip(req, res) {
  const { origin, destination, startDate = req.body.date, endDate = req.body.date } = req.body;
  const signal = AbortSignal.timeout(providerDeadline());
  const [weather, events, map] = await Promise.all([
    weatherAgent(destination, startDate, endDate, signal),
    eventAgent(destination, startDate, endDate, signal),
    origin ? mapAgent(origin, destination, "DRIVE", signal)
      : { status: "skipped", error_message: "Origin is required to fetch routes." },
  ]);
  const results = { weather, events, map };
  const agentStatuses = Object.fromEntries(Object.entries(results).map(([name, result]) => [
    name, result.status === "error"
      ? { status: result.status, code: result.code, message: result.error_message }
      : { status: result.status, ...(result.error_message && { message: result.error_message }) },
  ]));
  const failures = Object.values(results).filter((result) => result.status === "error");
  if (Object.values(results).every((result) => result.status !== "success")) {
    const code = failures.every((result) => result.code === "configuration_missing") ? "configuration_missing"
      : failures.some((result) => result.code === "provider_timeout") ? "provider_timeout" : "provider_failure";
    return sendError(res, agentHttpStatus(code), code, "Trip planning providers are unavailable.", { agentStatuses });
  }

  const routes = map.data?.routes ?? [];
  const routesList = routes.map(({ distanceMeters, duration }) => ({
    distance: Number.isFinite(distanceMeters) ? `${Math.round(distanceMeters / 1000)} km` : "N/A",
    duration: typeof duration === "string" && /^\d+(?:\.\d+)?s$/.test(duration)
      ? `${Math.round(Number(duration.slice(0, -1)) / 60)} min` : "N/A",
  }));
  const distance = routes[0]?.distanceMeters;
  const estimatedCost = Number.isFinite(distance) ? Math.round(distance / 1000 * 12) : null;
  const forecast = weather.data?.forecast?.[0] ?? null;
  const eventList = events.data?.events ?? [];
  const summary = [
    estimatedCost === null ? "Estimated cost unavailable" : `Estimated Cost: ?${estimatedCost}`,
    `Weather: ${weather.error_message ?? forecast?.description ?? "No forecast for these dates"}`,
    `Events: ${events.error_message ?? `${eventList.length} found`}`,
    `Routes: ${map.error_message ?? routesList.length}`,
  ].join(" ? ");
  res.json({
    success: true,
    partial: failures.length > 0 || map.status === "skipped",
    tripPlan: {
      origin, destination, startDate, endDate, summary, estimatedCost,
      agents: { weather: forecast, events: eventList, map: routesList },
      agentStatuses,
      createdAt: new Date().toISOString(),
    },
  });
}
