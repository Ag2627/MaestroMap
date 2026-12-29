import weatherAgent from "../agents/Weather.js";
import { agentHttpStatus, providerDeadline } from "../utils/providerHttp.js";
import { sendError } from "../utils/apiError.js";

export async function TripWeather(req, res) {
  const { destination, startDate, endDate } = req.body;
  const weather = await weatherAgent(destination, startDate, endDate, AbortSignal.timeout(providerDeadline()));
  const tripPlan = { destination, startDate, endDate, weather };
  if (weather.status === "error") {
    return sendError(res, agentHttpStatus(weather.code), weather.code, weather.error_message, { tripPlan });
  }
  res.json({ success: true, tripPlan });
}
