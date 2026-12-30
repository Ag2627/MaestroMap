import { shiftDate } from "../domain/trip/calendar.js";
import { inclusiveTripDays } from "../domain/trip/primitives.js";
import { selectedBudgetCandidate } from "../agents/ItineraryPlanner.js";
import { multiplyMinor } from "./travelCost.js";

const resultStatus = (result) => result?.status ?? "failure";
const describe = (result) => ({
  status: resultStatus(result), sources: result?.sources ?? [], assumptions: result?.assumptions ?? [],
  limitations: [...(result?.limitations ?? []), ...(result?.warnings ?? [])],
  code: result?.reason?.code ?? (result ? null : "comparison_unavailable"),
});
const words = (value = "") => value.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
const numericDelta = (left, right) => Number.isFinite(left) && Number.isFinite(right) ? right - left : null;
const moneyDelta = (left, right) => Number.isSafeInteger(left) && left >= 0 && Number.isSafeInteger(right) && right >= 0
  ? Number(BigInt(right) - BigInt(left)) : null;

function rainIndicator(day) {
  if (day.kind !== "forecast") return null;
  if (/\b(?:rain|rainy|drizzle|showers?|thunderstorms?)\b/i.test(day.description)) return true;
  return /\b(?:clear|clouds?|overcast|snow|mist|fog|haze)\b/i.test(day.description) ? false : null;
}

function summarizeWeather(result, dates) {
  const days = (result?.data?.days ?? []).filter(({ date }) => dates.includes(date)).map((day) => ({
    ...day, rainIndicator: rainIndicator(day),
  }));
  const forecastDates = days.filter(({ kind }) => kind === "forecast").map(({ date }) => date);
  return {
    ...describe(result), days, forecastDates, dayBoundary: result?.data?.dayBoundary ?? null,
    missingForecastDates: dates.filter((date) => !forecastDates.includes(date)),
  };
}

function summarizeRoutes(result) {
  const alternatives = (result?.data?.alternatives ?? []).slice(0, 8).map((route) => ({
    id: route.id, mode: route.transportMode, distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds,
    availability: route.availability, source: route.source,
  }));
  return {
    ...describe(result),
    modes: [...new Set(alternatives.map(({ mode }) => mode))], alternatives,
  };
}

function summarizeBudget(result, request) {
  const details = result?.data?.details;
  const chosen = selectedBudgetCandidate(result);
  const matches = details?.currency === request.currency && details?.travellerCount === request.travellerCount;
  return {
    ...describe(result),
    currency: details?.currency ?? request.currency, scope: "party", travellerCount: details?.travellerCount ?? request.travellerCount,
    coverage: matches ? chosen?.pricingCoverage ?? "unavailable" : "unavailable",
    feasibility: matches ? chosen?.feasibility ?? "unknown" : "unknown",
    selected: matches && chosen ? {
      id: chosen.id, direction: chosen.direction, transportMode: chosen.transportMode, nights: chosen.nights, rooms: chosen.rooms,
      durationSeconds: chosen.durationSeconds, drivingEstimate: chosen.drivingEstimate,
      unavailableCategories: chosen.unavailableCategories,
      knownSubtotalMinor: chosen.knownSubtotalMinor, totalMinor: chosen.totalMinor, remainingMinor: chosen.remainingMinor,
      amountOverMinor: chosen.amountOverMinor, priceCertainty: chosen.priceCertainty, breakdown: chosen.breakdown,
    } : null,
    rejected: details?.rejected ?? [],
  };
}

function summarizeEvents(result, budget, interests) {
  const admissions = budget.selected?.breakdown.find(({ category }) => category === "activities")?.evidence ?? [];
  const events = (result?.data?.events ?? []).slice(0, 50).map((event) => {
    const content = " " + words(event.name + " " + (event.description ?? "")) + " ";
    const matches = interests.filter((interest) => {
      const term = words(interest);
      return term.length >= 2 && content.includes(" " + term + " ");
    });
    const admission = event.id && admissions.find(({ referenceId, referenceDate }) =>
      referenceId === event.id && referenceDate === event.date);
    return {
      id: event.id, name: event.name, date: event.date, startsAt: event.startsAt, endsAt: event.endsAt,
      localTime: event.localTime, timeLabel: event.timeLabel, venue: event.venue, source: event.source, matches,
      admission: admission ? {
        amountMinor: multiplyMinor(admission.amountMinor, admission.quantity), scope: "party",
        priceType: "provider_quote", currency: budget.currency, source: admission.source, validUntil: admission.validUntil,
      } : null,
    };
  });
  const inventory = [...new Set((result?.sources ?? []).filter(({ dataset }) =>
    dataset === "discovery" || dataset === "local_events").map(({ provider, dataset }) => provider + "/" + dataset))].sort();
  return { ...describe(result), inventory, events, matchingEvents: events.filter(({ matches }) => matches.length).length };
}

function summarizeSide(context, side, id, dates, request) {
  const { weather, maps, events, budget } = context?.results ?? {};
  const price = summarizeBudget(budget, request);
  const execution = context?.execution;
  return {
    id, location: side.location,
    resolvedLocation: context?.locations?.destination ?? null, resolutionStatus: context?.locationResolution?.destination ?? "unavailable",
    resolutionCode: context?.locationResolution?.reason?.code ?? null,
    weather: summarizeWeather(weather, dates), routes: summarizeRoutes(maps), budget: price,
    events: summarizeEvents(events, price, request.preferences?.interests ?? []),
    execution: execution ? {
      runId: execution.runId, mode: execution.mode, protocolVersion: execution.protocolVersion ?? null, invokedTools: execution.invokedTools,
    } : null,
    advantages: [], limitations: [...(context?.warnings ?? []), ...(context?.limitations ?? [])],
  };
}

function compareWeather(a, b, dates, preference) {
  const matched = dates.flatMap((date) => {
    const left = a.days.find((day) => day.date === date && day.kind === "forecast");
    const right = b.days.find((day) => day.date === date && day.kind === "forecast");
    return left && right ? [{ left, right, date }] : [];
  });
  const fullCoverage = matched.length === dates.length;
  const rainComparable = matched.length > 0 && matched.every(({ left, right }) => left.rainIndicator !== null && right.rainIndicator !== null);
  const rainDays = rainComparable ? {
    a: matched.filter(({ left }) => left.rainIndicator).length,
    b: matched.filter(({ right }) => right.rainIndicator).length,
  } : null;
  const meanHighDeltaC = matched.length
    ? Math.round(matched.reduce((sum, { left, right }) => sum + (right.temperatureMaxC - left.temperatureMaxC), 0) * 10 / matched.length) / 10
    : null;
  const difference = !fullCoverage ? null : preference === "less_rain" && rainDays ? rainDays.a - rainDays.b
    : preference === "warmer" ? meanHighDeltaC : preference === "cooler" ? -meanHighDeltaC : null;
  return {
    matchedForecastDates: matched.map(({ date }) => date), fullCoverage, rainDays, meanHighDeltaC,
    advantage: difference > 0 ? "b" : difference < 0 ? "a" : null,
  };
}

function compareRoutes(a, b) {
  return a.modes.filter((mode) => b.modes.includes(mode)).flatMap((mode) => {
    const fastest = ({ alternatives }) => alternatives.filter((route) => route.mode === mode && Number.isFinite(route.durationSeconds))
      .sort((x, y) => x.durationSeconds - y.durationSeconds || x.id.localeCompare(y.id))[0];
    const left = fastest(a);
    const right = fastest(b);
    if (!left || !right) return [];
    return [{
      mode, aRouteId: left.id, bRouteId: right.id, durationDeltaSeconds: numericDelta(left.durationSeconds, right.durationSeconds),
      distanceDeltaMeters: numericDelta(left.distanceMeters, right.distanceMeters),
    }];
  });
}

function compareCosts(a, b, request) {
  const left = a.selected;
  const right = b.selected;
  const direction = request.journeyDirection;
  const sameDirection = Boolean(direction && left?.direction === direction && right?.direction === direction);
  const sameNights = Boolean(left && right && left.nights === right.nights);
  const sameParty = a.currency === b.currency && a.scope === b.scope && a.travellerCount === b.travellerCount;
  const comparableCategory = (category) => sameParty
    && (category !== "intercity_transport" || sameDirection) && (category !== "accommodation" || sameNights);
  const components = (left?.breakdown ?? []).flatMap((line) => {
    const other = right?.breakdown.find(({ category }) => category === line.category);
    if (!other?.complete || !line.complete || !comparableCategory(line.category)) return [];
    const deltaMinor = moneyDelta(line.amountMinor, other.amountMinor);
    return deltaMinor === null ? [] : [{ category: line.category, deltaMinor, aPriceType: line.priceType, bPriceType: other.priceType }];
  });
  return {
    currency: request.currency, scope: "party", direction: sameDirection ? direction : null,
    totalDeltaMinor: sameParty && sameDirection && sameNights && a.coverage === "complete" && b.coverage === "complete"
      ? moneyDelta(left.totalMinor, right.totalMinor) : null,
    components,
  };
}

function compareEvents(a, b) {
  const usable = (side) => ["success", "empty"].includes(side.status);
  const equivalent = usable(a) && usable(b) && a.inventory.length > 0
    && a.inventory.length === b.inventory.length && a.inventory.every((item, index) => item === b.inventory[index]);
  return {
    equivalent, advantage: !equivalent || Boolean(a.matchingEvents) === Boolean(b.matchingEvents) ? null
      : a.matchingEvents > 0 ? "a" : "b",
  };
}

function selectRecommendation(priority, factors, guidance) {
  const advantages = factors.filter(({ side }) => side);
  const winner = priority === "balanced"
    ? advantages.length && advantages.every(({ side }) => side === advantages[0].side) ? advantages[0].side : null
    : advantages.find(({ metric }) => metric === priority)?.side ?? null;
  const evidence = advantages.map(({ reason }) => reason);
  if (winner) {
    return {
      status: "conditional", destinationId: winner,
      reasons: [...evidence, "This recommendation applies to the compared evidence and the selected priority."],
    };
  }
  return {
    status: "no_clear_winner", destinationId: null,
    reasons: [advantages.length ? "The available advantages do not establish a winner for the selected priority."
      : "The comparable evidence does not establish a winner.", ...evidence, ...guidance],
  };
}

export function compareEvidence(contexts, request) {
  const dates = Array.from({ length: inclusiveTripDays(request.startDate, request.endDate) }, (_, index) => shiftDate(request.startDate, index));
  const [a, b] = request.destinations.map((side, index) => summarizeSide(contexts[index], side, index ? "b" : "a", dates, request));
  const weather = compareWeather(a.weather, b.weather, dates, request.weatherPreference);
  const routes = compareRoutes(a.routes, b.routes);
  const costs = compareCosts(a.budget, b.budget, request);
  const events = compareEvents(a.events, b.events);
  const route = routes[0];
  const name = (id) => id === "a" ? a.location.name : b.location.name;
  const factor = (metric, side, text) => ({ metric, side, reason: side ? name(side) + " " + text : null });
  const factors = [
    factor("lower_cost", costs.totalDeltaMinor > 0 ? "a" : costs.totalDeltaMinor < 0 ? "b" : null, "has a lower complete party estimate."),
    factor("shorter_travel", route?.durationDeltaSeconds > 0 ? "a" : route?.durationDeltaSeconds < 0 ? "b" : null,
      "has a shorter measured one-way route in the same transport mode."),
    factor("weather", weather.advantage, "matches the stated weather preference over the complete dates."),
    factor("events", events.advantage, "has a listed event that matches the interests within the compared inventories."),
  ];
  const guidance = [
    ...(costs.totalDeltaMinor === null ? ["Complete travel costs are missing or have incompatible journey or lodging scopes."] : []),
    ...(!weather.fullCoverage ? ["Forecast coverage does not match across the full trip."] : []),
    ...(!events.equivalent ? ["Event inventories or coverage differ. Listing counts do not establish an advantage."] : []),
  ];
  for (const side of [a, b]) {
    side.advantages = factors.filter((item) => item.side === side.id).map(({ reason }) => reason);
    if (side.weather.missingForecastDates.length) side.limitations.push("Date-specific forecasts are unavailable for some dates.");
    if (side.budget.coverage !== "complete") side.limitations.push("The available pricing does not establish a complete trip cost.");
    if (side.events.status === "failure") side.limitations.push("Event discovery was unavailable.");
  }
  const hasEvidence = (side) => side.weather.days.length > 0 || side.routes.alternatives.length > 0 ||
    ["success", "partial", "empty"].includes(side.events.status) || side.budget.selected?.knownSubtotalMinor != null;
  const availability = !hasEvidence(a) && !hasEvidence(b) ? "unavailable"
    : hasEvidence(a) && hasEvidence(b) && weather.fullCoverage && costs.totalDeltaMinor !== null && events.equivalent && routes.length
      ? "comparable" : "partial";
  return {
    destinations: [a, b], availability, differences: { weather, routes, costs, events },
    recommendation: selectRecommendation(request.priority, factors, guidance), limitations: guidance,
  };
}
