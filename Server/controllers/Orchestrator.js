import { toLegacyPlan } from "../domain/trip/legacyPlan.js";
import { planTripContext } from "../services/planTrip.js";
import { agentHttpStatus } from "../utils/providerHttp.js";
import { sendError } from "../utils/apiError.js";

export async function orchestrateTrip(req, res) {
  const plan = toLegacyPlan(await planTripContext(req.body));
  if (!plan.success) {
    return sendError(res, agentHttpStatus(plan.code), plan.code, "Trip planning providers are unavailable.", {
      agentStatuses: plan.agentStatuses,
    });
  }
  res.json(plan);
}
