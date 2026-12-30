const section = "bg-white/90 rounded-xl shadow-md border border-orange-200 p-5 space-y-3";

function price(amount, currency) {
  if (amount == null) return "Unavailable";
  const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
  return formatter.format(amount / 10 ** formatter.resolvedOptions().maximumFractionDigits);
}

const priceTypes = {
  estimate: "Estimate", provider_quote: "Provider quote", user_provided: "User-provided", unavailable: "Unavailable",
};

function status(result, empty, unavailable) {
  return result?.status === "empty" ? empty : unavailable;
}

function sources(result) {
  return result?.sources.map(({ provider, dataset, collectedAt }) => provider + " " + dataset + " (" + collectedAt + ")").join(", ");
}

export default function SavedPlanDetails({ snapshot }) {
  const { request, results, plannedAt } = snapshot;
  const { weather, maps, events, budget, itinerary } = results;
  const figures = budget?.data?.details;
  const candidate = figures?.candidates.find(({ id }) => id === figures.recommendationId) ?? figures?.candidates[0];
  const warnings = [...new Set([
    ...snapshot.assumptions, ...snapshot.warnings, ...snapshot.limitations,
    ...Object.values(results).flatMap((result) => [...(result.warnings ?? []), ...(result.limitations ?? [])]),
  ])];

  return (
    <div className="space-y-4">
      <section className={section}>
        <h2 className="text-xl font-bold text-orange-700">Saved trip snapshot</h2>
        <p>{request.origin?.name ?? "Origin unspecified"} to {request.destination.name}</p>
        <p>{request.startDate} to {request.endDate}{request.timeZone && " · " + request.timeZone}</p>
        <p>{request.travellerCount ? request.travellerCount + " travellers" : "Party size unspecified"} · {request.transportModes.join(", ")}</p>
        {request.totalBudget && <p>Party budget {price(request.totalBudget.amountMinor, request.currency)}</p>}
        {request.preferences?.interests && <p>Interests {request.preferences.interests.join(", ")}</p>}
        {request.preferences?.accommodationStyle && <p>Accommodation preference {request.preferences.accommodationStyle}</p>}
        {request.preferences?.notes && <p>{request.preferences.notes}</p>}
        <p className="text-sm text-gray-600">Saved evidence may be stale. {plannedAt && "Planning timestamp " + plannedAt + "."}</p>
      </section>
      <div className="grid lg:grid-cols-2 gap-4">
        <section className={section}>
          <h3 className="font-semibold">Saved routes</h3>
          {maps?.data?.alternatives.length ? <ul>{maps.data.alternatives.map((route) => <li key={route.id}>
            {route.transportMode} · {route.distanceMeters == null ? "Distance unavailable" : (route.distanceMeters / 1000).toLocaleString() + " km"}
            {" · "}{route.durationSeconds == null ? "Duration unavailable" : Math.round(route.durationSeconds / 60) + " min"}
          </li>)}</ul> : <p>{status(maps, "No routes in the snapshot.", "Route evidence unavailable.")}</p>}
          {sources(maps) && <p className="text-sm text-gray-600">{sources(maps)}</p>}
        </section>
        <section className={section}>
          <h3 className="font-semibold">Saved weather</h3>
          {weather?.data?.days.length ? <ul>{weather.data.days.map((day) => <li key={day.date}>
            {day.date} · {day.temperatureMinC}–{day.temperatureMaxC}°C · {day.description}
            {day.kind === "climate_estimate" ? " (climate estimate)" : " (forecast at planning time)"}
          </li>)}</ul> : <p>{status(weather, "No weather for the selected dates.", "Weather evidence unavailable.")}</p>}
          {weather?.data?.missingDates?.length > 0 && <p>Missing dates {weather.data.missingDates.join(", ")}</p>}
          {sources(weather) && <p className="text-sm text-gray-600">{sources(weather)}</p>}
        </section>
        <section className={section}>
          <h3 className="font-semibold">Saved events</h3>
          {events?.data?.events.length ? <ul>{events.data.events.map((event, index) => <li key={event.date + ":" + index}>
            {event.date} · {event.name}{event.venue?.name && " · " + event.venue.name} · {event.source.provider}
          </li>)}</ul> : <p>{status(events, "No events in the searched listings.", "Event evidence unavailable.")}</p>}
          {sources(events) && <p className="text-sm text-gray-600">{sources(events)}</p>}
        </section>
        <section className={section}>
          <h3 className="font-semibold">Saved budget</h3>
          {candidate ? <>
            <p>Pricing coverage {candidate.pricingCoverage}</p>
            <p className="font-medium">{candidate.totalMinor !== null ? "Estimated total " : "Known subtotal "}
              {price(candidate.totalMinor ?? candidate.knownSubtotalMinor, figures.currency)}</p>
            <ul>{candidate.breakdown.map(({ category, amountMinor, priceType, complete }) => <li key={category}>
              {category.replaceAll("_", " ")} · {price(amountMinor, figures.currency)} · {priceTypes[priceType]}
              {amountMinor !== null && !complete && " (partial)"}
            </li>)}</ul>
            {candidate.feasibility === "unknown" && <p>Overall budget feasibility is unknown.</p>}
          </> : <p>Budget evidence unavailable.</p>}
          {sources(budget) && <p className="text-sm text-gray-600">{sources(budget)}</p>}
        </section>
      </div>
      <section className={section}>
        <h3 className="font-semibold">Dated itinerary</h3>
        {itinerary?.data?.days.length ? <>
          <p className="text-sm text-gray-600">Suggested schedule. Opening hours and availability may have changed.</p>
          {itinerary.data.details.accommodation && <p>Suggested stay {itinerary.data.details.accommodation.title}</p>}
          {itinerary.data.days.map((day) => <div key={day.date}>
            <h4 className="font-medium">{day.date}{day.travel && day.travel !== "none" && " · Travel day"}</h4>
            {day.activities.length ? <ul className="list-disc pl-5">{day.activities.map((activity) => <li key={activity.referenceId}>
              {activity.schedule?.start ? activity.schedule.start + (activity.schedule.end ? "–" + activity.schedule.end : " (end unknown)") : "Time unknown"}
              {" · "}{activity.title}{activity.location?.name && " · " + activity.location.name}
            </li>)}</ul> : <p>No activities scheduled.</p>}
          </div>)}
        </> : <p>No dated itinerary in this saved plan.</p>}
      </section>
      {warnings.length > 0 && <section className={section}>
        <h3 className="font-semibold">Assumptions and limitations</h3>
        <ul className="list-disc pl-5">{warnings.map((note) => <li key={note}>{note}</li>)}</ul>
      </section>}
    </div>
  );
}
