import { createSavedPlanSnapshot, savedPlanBodyLimit } from "../domain/trip/savedPlan.js";
import { toLegacyPlan } from "../domain/trip/legacyPlan.js";
import { planTripContext } from "../services/planTrip.js";
import { agentHttpStatus } from "../utils/providerHttp.js";
import { sendError } from "../utils/apiError.js";

export const tripExecutionHeaders = {
  mode: "X-Trip-Execution-Mode",
  runId: "X-Trip-Run-Id",
  protocol: "X-Trip-Mcp-Protocol",
  invocations: "X-Trip-Mcp-Invocations",
  availability: "X-Trip-Data-Availability",
};

export async function orchestrateTrip(req, res) {
  const cancellation = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) cancellation.abort();
  };
  res.once("close", onClose);
  try {
    if (res.destroyed) cancellation.abort();
    const context = await planTripContext(req.body, { ownerId: req.user.userid, signal: cancellation.signal });
    if (cancellation.signal.aborted) return;

    const { execution } = context;
    res.set(tripExecutionHeaders.mode, execution.mode);
    res.set(tripExecutionHeaders.runId, execution.runId);
    res.set(tripExecutionHeaders.invocations, String(execution.invokedTools.length));
    res.set(tripExecutionHeaders.availability, execution.dataAvailability);
    if (execution.protocolVersion) res.set(tripExecutionHeaders.protocol, execution.protocolVersion);

    const plan = toLegacyPlan(context);
    if (!plan.success) {
      return sendError(res, agentHttpStatus(plan.code), plan.code, "Trip planning providers are unavailable.", {
        agentStatuses: plan.agentStatuses,
        ...(plan.budget && { budget: plan.budget }),
        ...(plan.itinerary && { itinerary: plan.itinerary }),
      });
    }
    if (req.query.snapshot === "1") {
      try {
        const snapshot = createSavedPlanSnapshot(context);
        if (Buffer.byteLength(JSON.stringify(snapshot)) > savedPlanBodyLimit - 128) {
          plan.snapshotUnavailable = "snapshot_size_limit";
        } else {
          plan.snapshot = snapshot;
        }
      } catch {
        plan.snapshotUnavailable = "snapshot_validation_failed";
      }
    }
    res.json(plan);
  } finally {
    res.off("close", onClose);
  }
}
