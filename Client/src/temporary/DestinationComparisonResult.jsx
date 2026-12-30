const card = "bg-white rounded-xl shadow-md border border-orange-200 p-5 space-y-4";
const headers = {
  intercity_transport: "Intercity transport", local_transport: "Local transport", accommodation: "Accommodation",
  food: "Food", activities: "Activities", other: "Other expenses",
};
const priceTypes = {
  estimate: "estimate", user_provided: "user supplied", provider_quote: "provider quote", unavailable: "unavailable",
};
const modeLabels = { DRIVE: "Drive", TRANSIT: "Public transport", WALK: "Walk", BICYCLE: "Cycle", TWO_WHEELER: "Two-wheeler", FLIGHT: "Fly" };

function amount(value, currency) {
  if (!Number.isFinite(value)) return "Unavailable";
  const format = new Intl.NumberFormat(undefined, { style: "currency", currency });
  return format.format(value / 10 ** format.resolvedOptions().maximumFractionDigits);
}

const time = (seconds) => Number.isFinite(seconds) ? Math.round(seconds / 60) + " min" : "Duration unavailable";
const distance = (metres) => Number.isFinite(metres) ? (metres / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " km" : "Distance unavailable";

function Weather({ data }) {
  return (
    <section>
      <h3 className="font-semibold text-gray-800">Weather</h3>
      {data.sources.length > 0 && <p className="text-sm text-gray-600">{[...new Set(data.sources.map(({ provider }) => provider))].join(", ")}</p>}
      {data.days.length ? <ul className="text-sm text-gray-700 space-y-1">
        {data.days.map((day) => <li key={day.date}>
          <span className="font-medium">{day.date}</span>{" · "}
          {day.temperatureMinC}–{day.temperatureMaxC}°C{" · "}{day.description}
          {day.kind === "climate_estimate" && " (historical climate)"}
        </li>)}
      </ul> : <p className="text-sm text-gray-600">Weather evidence unavailable.</p>}
      {data.missingForecastDates.length > 0 && <p className="text-sm text-amber-800">
        Forecasts missing for {data.missingForecastDates.length} date{data.missingForecastDates.length === 1 ? "" : "s"}.
      </p>}
    </section>
  );
}

function Routes({ data }) {
  return (
    <section>
      <h3 className="font-semibold text-gray-800">One-way routes</h3>
      {data.alternatives.length ? <ul className="text-sm text-gray-700 space-y-1">
        {data.alternatives.map((route) => <li key={route.id}>
          {modeLabels[route.mode] ?? route.mode}{" · "}{distance(route.distanceMeters)}{" · "}{time(route.durationSeconds)}
        </li>)}
      </ul> : <p className="text-sm text-gray-600">Route evidence unavailable.</p>}
      {[...new Set([...data.assumptions, ...data.limitations])].map((note) => <p key={note} className="text-sm text-gray-600">{note}</p>)}
    </section>
  );
}

function Costs({ data }) {
  const selected = data.selected;
  return (
    <section>
      <h3 className="font-semibold text-gray-800">Party cost</h3>
      <p className="text-sm text-gray-600">
        {data.coverage === "complete" ? "Complete estimate" : data.coverage === "partial" ? "Partial pricing" : "Pricing unavailable"}
        {selected?.direction && (" · " + (selected.direction === "return" ? "Return" : "One-way"))}
      </p>
      {selected && <>
        <dl className="text-sm text-gray-700">
          {selected.breakdown.map((line) => <div key={line.category} className="grid grid-cols-[1fr_auto] gap-3 py-1">
            <dt>{headers[line.category]}</dt>
            <dd className="text-right">{amount(line.amountMinor, data.currency)}
              {line.amountMinor !== null && " · " + priceTypes[line.priceType]}
              {line.amountMinor !== null && !line.complete && " (partial)"}
            </dd>
          </div>)}
        </dl>
        <p className="text-sm font-semibold text-gray-800">
          {selected.totalMinor !== null
            ? "Estimated total " + amount(selected.totalMinor, data.currency)
            : "Known subtotal " + amount(selected.knownSubtotalMinor, data.currency)}
        </p>
        {data.feasibility === "estimated_above_budget" && <p className="text-sm text-amber-800">
          Estimated {amount(selected.amountOverMinor, data.currency)} over budget.
        </p>}
        {data.feasibility === "estimated_within_budget" && <p className="text-sm text-gray-700">
          Estimated {amount(selected.remainingMinor, data.currency)} remaining.
        </p>}
        {data.feasibility === "unknown" && <p className="text-sm text-gray-600">Overall budget feasibility is unknown.</p>}
      </>}
      {data.rejected.length > 0 && <p className="text-sm text-amber-800">Some price inputs were incompatible or unavailable.</p>}
    </section>
  );
}

function Events({ data }) {
  return (
    <section>
      <h3 className="font-semibold text-gray-800">Dated events</h3>
      {data.events.length === 0 && <p className="text-sm text-gray-600">
        {data.status === "failure" ? "Event discovery unavailable." : "No matches in the available listings."}
      </p>}
      {data.status === "partial" && <p className="text-sm text-amber-800">Event coverage is partial.</p>}
      {data.events.length > 0 && <ul className="space-y-2 text-sm text-gray-700">
        {data.events.slice(0, 6).map((event, index) => <li key={event.id + ":" + event.date + ":" + index}>
          <strong>{event.name}</strong>{" · "}{event.date}{event.localTime && (" · " + event.localTime)}
          {event.venue?.name && (" · " + event.venue.name)}
          <span className="block text-gray-600">{event.source.provider}
            {event.matches.length > 0 && (" · Matches " + event.matches.join(", "))}
            {event.admission && (" · Admission " + amount(event.admission.amountMinor, event.admission.currency))}
          </span>
        </li>)}
      </ul>}
      {data.limitations.map((note) => <p key={note} className="text-sm text-gray-600">{note}</p>)}
    </section>
  );
}

export default function DestinationComparisonResult({ comparison }) {
  const { shared, destinations, differences, recommendation, availability, execution } = comparison;
  const recommended = destinations.find(({ id }) => id === recommendation.destinationId);
  return (
    <div className="space-y-6" aria-live="polite">
      <div className={card}>
        <h2 className="text-xl font-bold text-gray-800">{recommended ? "Conditional recommendation · " + recommended.location.name : "No clear winner"}</h2>
        {availability !== "comparable" && <p className="text-sm text-amber-800">
          {availability === "unavailable" ? "Travel evidence unavailable for this comparison." : "Some travel evidence is incomplete."}
          {execution.timedOut && " The comparison reached its deadline."}
        </p>}
        <ul className="list-disc pl-5 text-sm space-y-1 text-gray-700">{recommendation.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        <p className="text-sm text-gray-600">From {shared.origin.name} · {shared.startDate} to {shared.endDate} · {shared.travellerCount} travellers</p>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {destinations.map((side) => <article key={side.id} className={card}>
          <h2 className="text-2xl font-bold text-gray-800">{side.location.name}</h2>
          {side.advantages.map((note) => <p key={note} className="text-sm font-medium text-gray-700">{note}</p>)}
          <Weather data={side.weather} />
          <Routes data={side.routes} />
          <Costs data={side.budget} />
          <Events data={side.events} />
          {side.resolutionStatus === "ambiguous" && <p className="text-sm text-amber-800">Choose a more specific place to improve location coverage.</p>}
        </article>)}
      </div>
      <div className={card}>
        <h2 className="text-xl font-bold text-gray-800">Comparable differences</h2>
        <p className="text-sm text-gray-700">Matched forecast dates: {differences.weather.matchedForecastDates.length}.</p>
        {differences.weather.rainDays && <p className="text-sm text-gray-700">
          Rain indicators on matched forecast dates: {differences.weather.rainDays.a} for the first destination, {differences.weather.rainDays.b} for the second.
        </p>}
        <p className="text-sm text-gray-700">Complete cost difference, second destination minus first: {amount(differences.costs.totalDeltaMinor, shared.currency)}.</p>
        {differences.routes.map((route) => <p key={route.mode} className="text-sm text-gray-700">
          {modeLabels[route.mode]} travel time difference, second destination minus first: {time(route.durationDeltaSeconds)}.
        </p>)}
        {differences.costs.components.length > 0 && <dl className="text-sm text-gray-700">
          {differences.costs.components.map((row) => <div key={row.category} className="flex justify-between gap-3">
            <dt>{headers[row.category]}</dt><dd>{amount(row.deltaMinor, shared.currency)}</dd>
          </div>)}
        </dl>}
        {comparison.limitations.map((note) => <p key={note} className="text-sm text-gray-600">{note}</p>)}
      </div>
    </div>
  );
}
