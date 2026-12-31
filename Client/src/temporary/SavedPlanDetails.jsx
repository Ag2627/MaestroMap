import TripEvidence from "../components/planner/TripEvidence";
import { formatPartyMoney } from "../lib/planner";

export default function SavedPlanDetails({ snapshot }) {
  const { request, results, plannedAt } = snapshot;
  const limitations = [...new Set([...snapshot.assumptions, ...snapshot.warnings, ...snapshot.limitations])];
  return <div className="space-y-4">
    <section className="space-y-2 rounded-xl border border-orange-200 bg-white p-5">
      <h2 className="text-xl font-bold text-orange-700">Saved trip snapshot</h2>
      <p>{request.origin?.name ?? "Origin unspecified"} to {request.destination.name}</p>
      <p>{request.startDate} to {request.endDate}{request.timeZone && " · " + request.timeZone}</p>
      <p>{request.travellerCount ? request.travellerCount + " travellers" : "Party size unspecified"}</p>
      {request.totalBudget && <p>Party budget {formatPartyMoney(request.totalBudget.amountMinor, request.currency)}</p>}
      {request.preferences?.interests && <p>Interests {request.preferences.interests.join(", ")}</p>}
      {request.preferences?.accommodationStyle && <p>Accommodation preference {request.preferences.accommodationStyle}</p>}
      {request.preferences?.notes && <p>{request.preferences.notes}</p>}
      <p className="text-sm text-gray-600">Saved evidence may be stale. {plannedAt && "Planning timestamp " + plannedAt + "."}</p>
    </section>
    <TripEvidence request={request} results={results} />
    {limitations.length > 0 && <section className="rounded-xl border border-orange-200 bg-white p-5">
      <h3 className="font-semibold">Planning assumptions and limitations</h3>
      <ul className="list-disc pl-5 text-sm">{limitations.map((message) => <li key={message}>{message}</li>)}</ul>
    </section>}
  </div>;
}
