import eventAgent from "../agents/Events.js";
import { agentHttpStatus, providerDeadline } from "../utils/providerHttp.js";
import { sendError } from "../utils/apiError.js";

export async function EventsController(req, res) {
  const { destination, startDate, endDate, timeZone } = req.body;
  const event = await eventAgent(destination, startDate, endDate, AbortSignal.timeout(providerDeadline()), timeZone);
  const tripPlan = { destination: typeof destination === "string" ? destination : destination.name, startDate, endDate, event };
  if (event.status === "error") {
    return sendError(res, agentHttpStatus(event.code), event.code, event.error_message, { tripPlan });
  }
  res.json({ success: true, tripPlan });
}
