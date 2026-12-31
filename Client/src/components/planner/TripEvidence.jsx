import { useState } from "react";
import { expenseLabels, formatPartyMoney, formatTravelDuration, transportLabels, tripNights } from "../../lib/planner";
import RoutePreview from "./RoutePreview";

const labels = { estimate: "Estimate", user_provided: "User estimate", provider_quote: "Provider quote", unavailable: "Unavailable" };
const panel = "min-w-0 space-y-3 rounded-xl border border-orange-200 bg-white p-4 sm:p-5";
const title = "font-semibold text-lg text-gray-900";
const note = "text-sm text-gray-600";
const placeTime = (value, timeZone) => new Intl.DateTimeFormat(undefined, {
  timeZone: timeZone || "UTC", dateStyle: "medium", timeStyle: "short",
}).format(new Date(value)) + (timeZone ? "" : " UTC");
const modeName = (code) => transportLabels[code] ?? code;

function EvidenceNotes({ result }) {
  const notes = [...new Set([...(result?.assumptions ?? []), ...(result?.warnings ?? []), ...(result?.limitations ?? [])])];
  return <>
    {notes.length > 0 && <ul className={note + " list-disc space-y-1 pl-5"}>
      {notes.map((message) => <li key={message}>{message}</li>)}
    </ul>}
    {result?.sources?.length > 0 && <p className={note}>
      Sources {Array.from(new Set(result.sources.map(({ provider }) => provider))).join(", ")}
      {result.collectedAt && " · collected " + result.collectedAt.slice(0, 10)}
    </p>}
  </>;
}

export function ForecastEvidence({ result, request }) {
  const days = result?.data?.days ?? [];
  const count = tripNights(request.startDate, request.endDate);
  const forecast = new Set(days.filter(({ kind }) => kind === "forecast").map(({ date }) => date));
  const missing = count === null ? [] : Array.from({ length: count + 1 }, (_, index) =>
    new Date(Date.parse(request.startDate) + 86400000 * index).toISOString().slice(0, 10))
    .filter((date) => !forecast.has(date));
  const unavailable = result?.reason?.code === "outside_forecast_horizon" ? result.reason.message
    : result?.status === "empty" ? "The provider returned no weather for these dates." : "Weather evidence is unavailable.";
  return <section className={panel} aria-label="Weather">
    <h3 className={title}>Weather</h3>
    {days.length ? <ul className="space-y-2 text-sm">
      {days.map((day) => <li key={day.date}>
        <strong>{day.date}</strong> · {day.temperatureMinC} to {day.temperatureMaxC}°C · {day.description}
        {day.kind === "climate_estimate" && <span className="ml-2 text-amber-800">Historical climate estimate</span>}
      </li>)}
    </ul> : <p className={note}>{unavailable}</p>}
    {missing.length > 0 && <details className={note}>
      <summary className="cursor-pointer">Forecasts missing for {missing.length} of {missing.length + forecast.size} dates</summary>
      <p className="mt-1">{missing.join(", ")}</p>
    </details>}
    <EvidenceNotes result={result} />
  </section>;
}

function usableLink(url) {
  if (typeof url !== "string") return null;
  try {
    const link = new URL(url);
    return ["https:", "http:"].includes(link.protocol) && !link.username && !link.password ? link.href : null;
  } catch { return null; }
}

export function EventEvidence({ result, links = [], timeZone }) {
  const events = result?.data?.events ?? [];
  return <section className={panel} aria-label="Events">
    <h3 className={title}>Local events</h3>
    {events.length ? <ul className="max-h-80 space-y-3 overflow-auto text-sm">
      {events.map((event, index) => {
        const link = usableLink(links[index]);
        return <li key={event.date + ":" + index} className="border-b border-orange-100 pb-2">
          <strong>{event.name}</strong>
          <p>{event.localTime || event.timeLabel ? event.date + " " + (event.localTime ?? event.timeLabel)
            : event.startsAt ? placeTime(event.startsAt, timeZone) : event.date + " · time unavailable"}</p>
          <p className={note}>{event.venue?.name ? event.venue.name + " · " : ""}{event.source.provider}</p>
          {link && <a className="text-orange-800 underline" href={link} target="_blank" rel="noreferrer">Event listing</a>}
        </li>;
      })}
    </ul> : <p className={note}>{result?.status === "empty"
      ? "The searched listings returned no matching events."
      : "Event listings are unavailable for this trip."}</p>}
    <EvidenceNotes result={result} />
  </section>;
}

function getCandidate(result) {
  const details = result?.data?.details;
  return details?.candidates.find(({ id }) => id === details.recommendationId) ?? details?.candidates[0];
}

function MapsEvidence({ result, budget, geometry = [], mapsReady }) {
  const routes = result?.data?.alternatives ?? [];
  const recommended = budget?.data?.details?.recommendationId && getCandidate(budget)?.transportId;
  const [routeId, setRouteId] = useState(null);
  const [showMap, setShowMap] = useState(false);
  const selected = routes.find(({ id }) => id === routeId)
    ?? routes.find(({ id }) => "route:" + id === recommended) ?? routes[0];
  const path = geometry.find(({ id }) => id === selected?.id);
  return <section className={panel} aria-label="Routes">
    <h3 className={title}>One-way route alternatives</h3>
    {routes.length ? <>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Available routes">
        {routes.map((route, index) => <li key={route.id}>
          <button type="button" aria-pressed={route.id === selected?.id} onClick={() => setRouteId(route.id)}
            className={"h-full w-full rounded-lg border p-3 text-left text-sm " +
              (route.id === selected?.id ? "border-orange-500 bg-orange-50" : "border-orange-200")}>
            <span className="block font-semibold">{modeName(route.transportMode)} · Route {index + 1}</span>
            {route.distanceMeters == null ? "Distance unavailable" : (route.distanceMeters / 1000).toLocaleString() + " km"}
            {" · "}{formatTravelDuration(route.durationSeconds)}
            {"route:" + route.id === recommended && <span className="block font-medium text-orange-800">Used in the budget recommendation</span>}
            {route.description && <span className="block text-gray-600">{route.description}</span>}
          </button>
        </li>)}
      </ul>
      {path && mapsReady ? <>
        <button type="button" aria-expanded={showMap} onClick={() => setShowMap(!showMap)} className="text-sm font-semibold text-orange-800 underline">
          {showMap ? "Hide route map" : "Show route map"}
        </button>
        {showMap && <RoutePreview value={path.geometry.value} />}
      </> : <p className={note}>Map preview unavailable for the selected route.</p>}
    </> : <p className={note}>{result?.reason?.code === "transport_mode_unavailable"
      ? "Routes are unavailable for the selected transport mode."
      : result?.status === "empty" ? "The provider returned no routes." : "Routes are unavailable."}</p>}
    <EvidenceNotes result={result} />
  </section>;
}

export function BudgetEvidence({ result }) {
  const details = result?.data?.details;
  const candidate = getCandidate(result);
  const money = (amount) => formatPartyMoney(amount, details?.currency ?? "INR");
  return <section className={panel} aria-label="Budget">
    <h3 className={title}>Trip budget for the party</h3>
    {candidate ? <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className={note}>{candidate.pricingCoverage === "complete" ? "Complete estimate" : "Known subtotal"}</p>
          <p className="text-2xl font-semibold text-gray-900">{money(candidate.totalMinor ?? candidate.knownSubtotalMinor)}</p>
        </div>
        <div className={note}>
          {candidate.remainingMinor != null && <p>{money(candidate.remainingMinor)} remaining against your budget</p>}
          {candidate.amountOverMinor != null && <p>{money(candidate.amountOverMinor)} above your budget</p>}
          {candidate.feasibility === "unknown" && <p>Incomplete pricing leaves overall budget feasibility unknown.</p>}
          {candidate.feasibility === "budget_not_set" && <p>No total trip budget was entered.</p>}
          {details.recommendationId && <p>{modeName(candidate.transportMode)} · {candidate.nights} accommodation nights in the recommended option</p>}
        </div>
      </div>
      <dl className="divide-y divide-orange-100 text-sm">
        {candidate.breakdown.map((line) => <div key={line.category} className="grid gap-1 py-2 sm:grid-cols-2">
          <dt>{expenseLabels[line.category]}</dt>
          <dd>
            <strong>{money(line.amountMinor)}</strong>{line.amountMinor !== null && " · " + labels[line.priceType]}
            {!line.complete && line.amountMinor !== null && " · partial"}
            {line.sources.length > 0 && <span className="block text-gray-600">
              {Array.from(new Set(line.sources.map(({ provider, collectedAt }) => provider + " (" + collectedAt.slice(0, 10) + ")"))).join(", ")}
            </span>}
          </dd>
        </div>)}
      </dl>
      {details.candidates.length > 1 && <details className="rounded-lg border border-orange-200 p-3 text-sm">
        <summary className="cursor-pointer font-medium">Compare evaluated options</summary>
        <ul className="mt-2 space-y-2">
          {details.candidates.map((option, index) => <li key={option.id}>
            Option {index + 1}{option.id === details.recommendationId && " (recommended)"} · {modeName(option.transportMode) ?? "Unpriced transport"}
            {" · "}{option.nights} nights{option.rooms !== null && ", " + option.rooms + " rooms"}
            {" · "}{option.totalMinor !== null ? money(option.totalMinor) + " total" : money(option.knownSubtotalMinor) + " known subtotal"}
            {" · "}{formatTravelDuration(option.durationSeconds)}
          </li>)}
        </ul>
      </details>}
      {details.savingsMinor != null && <p className="text-sm">Estimated savings against the comparable baseline {money(details.savingsMinor)}</p>}
      {details.tradeOffs?.length > 0 && <ul className={note + " list-disc space-y-1 pl-5"}>
        {details.tradeOffs.map((text) => <li key={text}>{text}</li>)}
      </ul>}
      {details.rejected?.length > 0 && <p className={note}>Some prices could not be used for this trip. Review dates, scope, room capacity and price currency.</p>}
    </> : <p className={note}>{result?.status === "failure" ? "Budget analysis is unavailable." : result
      ? "There was too little price evidence to estimate this trip." : "Budget analysis was not requested."}</p>}
    <EvidenceNotes result={result} />
  </section>;
}

const assistanceLabels = {
  ai_assisted: "AI-assisted ranking",
  deterministic: "Planned from the available evidence",
  deterministic_fallback: "Planned from the available evidence after AI assistance was unavailable",
};

export function ItineraryEvidence({ result }) {
  const { data } = result ?? {};
  const details = data?.details;
  const travel = details?.transport;
  return <section className={panel} aria-label="Itinerary">
    <h3 className={title}>Day-by-day itinerary</h3>
    {details ? <>
      <p className={note}>{assistanceLabels[details.assistance]} · Suggested schedule</p>
      {details.timeZone && <p className={note}>Destination time zone {details.timeZone}</p>}
      {details.accommodation && <p className="text-sm">Suggested stay <strong>{details.accommodation.title}</strong></p>}
      {travel && <p className={note}>
        {travel.mode && modeName(travel.mode) + " · "}{formatTravelDuration(travel.durationSeconds)}
        {" · "}{travel.arrivalAt ? "Arrival " + placeTime(travel.arrivalAt, details.timeZone) +
          (travel.arrivalEvidence === "estimated_from_route" ? " (estimated)" : " (provided)") : "Arrival time unavailable"}
        {travel.returnDepartureAt && " · Return departure " + placeTime(travel.returnDepartureAt, details.timeZone)}
      </p>}
      <ol className="space-y-3">
        {data.days.map((day) => <li key={day.date} className="rounded-lg bg-orange-50 p-3">
          <h4 className="font-medium">Day {day.dayNumber} · {day.date}{day.travel && day.travel !== "none" && " · Travel day"}</h4>
          {day.weather === "rain_forecast" && <p className={note}>Rain in the forecast</p>}
          {day.weather === "climate_estimate" && <p className={note}>Historical climate estimate available</p>}
          {day.activities.length ? <ul className="mt-2 space-y-2">
            {day.activities.map((activity) => <li key={activity.referenceId} className="text-sm">
              <strong>{activity.title}</strong>{" · "}
              {activity.schedule ? activity.schedule.start + (activity.schedule.end ? "–" + activity.schedule.end : " (end unknown)") : "Time unknown"}
              {activity.kind === "event" && " · Event listing"}
              {activity.location?.name && " · " + activity.location.name}
              {activity.priceEvidence && <p className={note}>
                {formatPartyMoney(activity.priceEvidence.partyAmountMinor, activity.priceEvidence.currency)}
                {activity.priceEvidence.countedInBudget && " · included in the budget estimate"}
              </p>}
            </li>)}
          </ul> : <p className={note}>No grounded activities scheduled.</p>}
        </li>)}
      </ol>
      {details.decisions.length > 0 && <div className="text-sm">
        <h4 className="font-semibold">What shaped this schedule</h4>
        <ul className="mt-1 list-disc pl-5">{details.decisions.map((decision) => <li key={decision}>{decision}</li>)}</ul>
      </div>}
      {details.unscheduled.length > 0 && <p className={note}>{details.unscheduled.length} activities could not be scheduled with the available time or evidence.</p>}
    </> : <p className={note}>{result ? "A dated itinerary is unavailable." : "A dated itinerary was not requested."}</p>}
    <EvidenceNotes result={result} />
  </section>;
}

export default function TripEvidence({ request, results, view, mapsReady }) {
  return <div className="space-y-4">
    <div className="grid gap-4 lg:grid-cols-2">
      <ForecastEvidence request={request} result={results.weather} />
      <EventEvidence result={results.events} links={view?.eventLinks} timeZone={request.timeZone} />
    </div>
    <MapsEvidence result={results.maps} budget={results.budget} geometry={view?.routeGeometry} mapsReady={mapsReady} />
    <BudgetEvidence result={results.budget} />
    <ItineraryEvidence result={results.itinerary} />
  </div>;
}
