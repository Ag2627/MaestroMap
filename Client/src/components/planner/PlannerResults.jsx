import { Link } from "react-router-dom";
import { formatPartyMoney, plannerActivity } from "../../lib/planner";
import CalendarExport from "../../temporary/CalendarExport";
import TripEvidence from "./TripEvidence";

export default function PlannerResults({ result, mapsReady, ownerId, saving, savedId, saveError, onSave }) {
  const { response, request, draft } = result;
  const snapshot = response.snapshot;
  const optional = response.tripPlan ?? response;
  const results = { ...snapshot?.results, ...response.planner?.travelEvidence,
    budget: optional.budget ?? snapshot?.results.budget, itinerary: optional.itinerary ?? snapshot?.results.itinerary };
  const limitedSnapshot = [snapshot?.results.events, snapshot?.results.itinerary, snapshot?.results.maps]
    .some((result) => result?.reason?.code === "listing_retention");
  const activity = plannerActivity(response.planner, results, request);
  const details = snapshot?.request ?? request;
  const limitations = [...new Set([...(snapshot?.warnings ?? []), ...(snapshot?.assumptions ?? []), ...(snapshot?.limitations ?? [])])];
  return <section aria-label="Trip plan results" className="space-y-4 border-t border-orange-100 pt-5">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="text-xl font-bold text-gray-900">{details.origin.name} to {details.destination.name}</h2>
        <p className="text-sm text-gray-600">{details.startDate} to {details.endDate}
          {details.travellerCount && " · " + details.travellerCount + " travellers"}</p>
      </div>
      {savedId ? <Link className="font-semibold text-orange-800 underline" to={"/my-trips/" + savedId}>Open saved trip</Link>
        : draft && <button type="button" disabled={saving} onClick={onSave}
          className="rounded-lg bg-orange-600 px-4 py-2.5 font-semibold text-white disabled:opacity-60">
          {saving ? "Saving…" : "Save trip"}
        </button>}
    </div>
    {saveError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{saveError}</p>}
    {limitedSnapshot && <p className="text-sm text-gray-700">Some provider results are available in the live plan only and are excluded from the saved snapshot.</p>}
    {response.snapshotUnavailable && <p className="text-sm text-amber-900">The trip evidence could not be prepared as a saveable snapshot.</p>}
    {response.success === true && !snapshot && optional.summary &&
      <p className="text-sm text-gray-700">{optional.summary}</p>}
    <div className="rounded-xl bg-orange-50 p-4">
      <h3 className="font-semibold">Planning status</h3>
      <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {activity.agents.map(({ id, label, status }) => <div key={id} className="rounded-md bg-white px-3 py-2 text-sm">
          <dt className="font-semibold text-gray-800">{label}</dt><dd className="text-gray-600">{status}</dd>
        </div>)}
      </dl>
      {activity.execution?.runId && <details className="mt-3 text-sm text-gray-600">
        <summary className="cursor-pointer">Technical details</summary>
        {activity.usedMcp && <p>MCP used · {activity.execution.mcpInvocations} tool calls · protocol {activity.execution.protocolVersion}</p>}
        {activity.direct && <p>Direct execution</p>}
        <p className="break-all">Run ID {activity.execution.runId}</p>
      </details>}
    </div>
    {!request.budgetOptions && Number.isFinite(optional.estimatedCost) && <p className="text-sm text-gray-700">
      Driving cost estimate {formatPartyMoney(optional.estimatedCost * 100, "INR")}. The basic route estimate covers transport only.
    </p>}
    <TripEvidence request={details} results={results} view={response.planner} mapsReady={mapsReady} />
    {limitations.length > 0 && <details className="rounded-lg border border-orange-200 p-4 text-sm text-gray-700">
      <summary className="cursor-pointer font-medium">Planning assumptions and limitations</summary>
      <ul className="mt-2 list-disc pl-5">{limitations.map((message) => <li key={message}>{message}</li>)}</ul>
    </details>}
    {snapshot?.results.itinerary?.data?.days.some(({ activities }) => activities.length > 0) &&
      (savedId ? <CalendarExport ownerId={ownerId} trip={{ _id: savedId, destinationName: details.destination.name, snapshot }} />
        : <p className="text-sm text-gray-600">Save this trip to review and export its itinerary to Google Calendar.</p>)}
  </section>;
}
