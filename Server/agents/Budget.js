import Joi from "joi";
import {
  budgetToolInputSchema, categories, maxDrivingRoutes, maxReportedCandidates, trustedBudgetQuotesSchema,
} from "../domain/trip/budgetContracts.js";
import { collectedSource, validateAgentResult } from "../domain/trip/results.js";
import { DAY_MS } from "../domain/trip/primitives.js";
import { estimateDrivingCost, multiplyMinor, subtotalMinor } from "../services/travelCost.js";

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const addable = (amount, currency) => amount === null ? null : { amountMinor: amount, currency, scope: "party", priceType: "estimate" };
const unknown = (category, label) => ({
  category, label, amountMinor: null, complete: false, availability: "unavailable", priceType: "unavailable", sources: [], evidence: [],
});
const quoteIsFresh = ({ availability, source, validUntil }, time) => {
  const collected = Date.parse(source.collectedAt);
  return availability === "available" && collected <= time && time - collected < DAY_MS
    && (validUntil === undefined || Date.parse(validUntil) > time);
};

export function budgetInputForTrip(request) {
  const { startDate, endDate, currency, travellerCount, transportModes, totalBudget, budgetOptions, preferences } = request;
  return {
    startDate, endDate, currency, transportModes,
    ...(travellerCount !== undefined && { travellerCount }), ...(totalBudget && { totalBudget }),
    ...(budgetOptions && { budgetOptions }),
    ...(preferences?.accommodationStyle && { accommodationStyle: preferences.accommodationStyle }),
  };
}

function evidence(price, quantity, source, validUntil, referenceId, referenceDate) {
  return { ...price, quantity, source, ...(validUntil && { validUntil }), ...(referenceId && { referenceId, referenceDate }) };
}

function breakdownLine(category, label, parts, priceType, complete = true, extraSources = []) {
  const amounts = parts.map(({ amountMinor, quantity }) => multiplyMinor(amountMinor, quantity));
  const amountMinor = amounts.includes(null) ? null : subtotalMinor(amounts);
  return {
    ...unknown(category, label),
    amountMinor, complete: complete && amountMinor !== null,
    availability: amountMinor === null ? "unavailable" : complete ? "available" : "partial",
    priceType: amountMinor === null ? "unavailable" : priceType,
    sources: [...new Set([...parts.map(({ source }) => source), ...extraSources])],
    evidence: parts.map(({ amountMinor, scope, quantity, source, validUntil, referenceId, referenceDate }) =>
      evidence({ amountMinor, scope }, quantity, source, validUntil, referenceId, referenceDate)),
  };
}

function tripCost(parts, budgetMinor) {
  const known = parts.map(({ amountMinor }) => amountMinor);
  const knownSubtotalMinor = subtotalMinor(known);
  const complete = knownSubtotalMinor !== null && parts.every((part) => part.complete);
  const totalMinor = complete ? knownSubtotalMinor : null;
  const difference = complete && budgetMinor !== null ? budgetMinor - totalMinor : null;
  const types = new Set(parts.filter(({ amountMinor }) => amountMinor !== null).map(({ priceType }) => priceType));
  return {
    knownSubtotalMinor, totalMinor,
    pricingCoverage: complete ? "complete" : knownSubtotalMinor === null ? "unavailable" : "partial",
    feasibility: !complete ? "unknown" : difference === null ? "budget_not_set"
      : difference >= 0 ? "estimated_within_budget" : "estimated_above_budget",
    remainingMinor: difference === null ? null : Math.max(difference, 0),
    amountOverMinor: difference === null ? null : Math.max(-difference, 0),
    unavailableCategories: parts.filter(({ complete }) => !complete).map(({ category }) => category),
    priceCertainty: !types.size ? "unavailable" : types.has("provider_quote")
      ? types.size === 1 ? "quotes" : "mixed" : "estimated_or_user_provided",
  };
}

function estimateRoutes(routes, options, currency, direction, userSource, estimateSource, reject) {
  if (!options.driving || !direction) return [];
  const candidates = routes.filter((route) => route.transportMode === "DRIVE" && route.distanceMeters !== null).slice(0, maxDrivingRoutes);
  return candidates.flatMap((route) => {
    const id = "route:" + route.id;
    if (options.driving.currency !== currency) return reject("intercity_transport", id, "currency_mismatch");
    const cost = estimateDrivingCost(route.distanceMeters, direction, options.driving);
    const label = route.description?.slice(0, 160).trimEnd() ?? "Driving route " + route.id;
    const parts = cost.fuelMinor === null ? [] : [evidence({ amountMinor: cost.fuelMinor, scope: "party" }, 1, estimateSource)];
    if (options.driving.additionalMinorPerVehicleJourney !== undefined && cost.additionalMinor !== null) {
      parts.push(evidence({ amountMinor: options.driving.additionalMinorPerVehicleJourney, scope: "per_journey" }, cost.quantity, userSource));
    }
    const duration = route.durationSeconds === null ? null : route.durationSeconds * (direction === "return" ? 2 : 1);
    return [{
      id, mode: "DRIVE", duration: duration > Number.MAX_SAFE_INTEGER ? null : duration,
      drivingEstimate: {
        distanceMeters: route.distanceMeters, fuelMinorPerLitre: options.driving.fuelMinorPerLitre,
        mileageMetresPerLitre: options.driving.mileageMetresPerLitre, vehicles: options.driving.vehicles,
        journeys: direction === "return" ? 2 : 1, fuelMinor: cost.fuelMinor,
        additionalMinorPerVehicleJourney: options.driving.additionalMinorPerVehicleJourney ?? null, additionalMinor: cost.additionalMinor,
      },
      line: breakdownLine("intercity_transport", label, parts, "estimate", cost.fuelMinor !== null && cost.additionalMinor !== null, [route.source, userSource]),
    }];
  });
}

export function getBudget(input, { mapsResult, quotes = {}, now = Date.now, signal } = {}) {
  signal?.throwIfAborted();
  const trip = Joi.attempt(input, budgetToolInputSchema, { convert: false });
  const trusted = Joi.attempt(quotes, trustedBudgetQuotesSchema, { convert: false });
  const routes = mapsResult ? validateAgentResult(mapsResult) : undefined;
  if (routes && routes.agent !== "maps") throw new TypeError("Expected a Maps result.");
  const options = trip.budgetOptions ?? {};
  const time = now();
  const stamp = new Date(time).toISOString();
  const userSource = collectedSource("User", "supplied_cost_assumptions", stamp);
  const estimateSource = collectedSource("MaestroMap", "deterministic_budget", stamp);
  const { currency } = trip;
  const people = trip.travellerCount ?? null;
  const budgetMinor = trip.totalBudget?.amountMinor ?? null;
  const direction = options.journeyDirection ?? null;
  const journeys = direction === "return" ? 2 : 1;
  const nights = (Date.parse(trip.endDate) - Date.parse(trip.startDate)) / DAY_MS;
  const rejected = [];
  const reject = (category, id, code) => { rejected.push({ category, id, code }); return []; };
  const combineEvidence = (group) => [
    ...(options[group] ?? []).map((option) => ({ ...option, kind: "user_provided", source: userSource })),
    ...(trusted[group] ?? []).map((option) => ({ ...option, kind: "provider_quote" })),
  ];
  const prefix = (option) => (option.kind === "provider_quote" ? "quote:" : "user:") + option.id;
  const issue = (option) => option.price && option.price.currency !== currency ? "currency_mismatch"
    : option.kind === "provider_quote" && !quoteIsFresh(option, time) ? "quote_unavailable_or_stale" : null;
  const alternatives = (routes?.data?.alternatives ?? []).filter((route) => trip.transportModes.includes(route.transportMode));
  const driving = estimateRoutes(alternatives, options, currency, direction, userSource, estimateSource, reject);

  const travel = combineEvidence("transport").flatMap((option) => {
    const id = prefix(option);
    const problem = issue(option) ?? (!trip.transportModes.includes(option.mode) ? "transport_mode_mismatch"
      : !direction || option.direction !== direction ? "journey_direction_mismatch"
      : option.departureDate !== trip.startDate || (direction === "return" && option.returnDate !== trip.endDate) ? "travel_dates_mismatch" : null);
    if (problem) return reject("intercity_transport", id, problem);
    const quantity = option.price?.scope === "per_traveller" ? people : option.price?.scope === "per_journey" ? journeys : 1;
    const parts = option.price && quantity !== null ? [evidence(option.price, quantity, option.source, option.validUntil)] : [];
    return [{
      id, mode: option.mode, duration: option.durationSeconds ?? null,
      line: breakdownLine("intercity_transport", option.label, parts, option.kind, true, [option.source]),
    }];
  }).concat(driving);

  const lodging = options.lodgingNotNeeded ? [{
    id: "lodging_not_needed", rooms: null,
    line: breakdownLine("accommodation", "Accommodation declared unnecessary", [
      evidence({ amountMinor: 0, scope: "party" }, 1, userSource),
    ], "user_provided"),
  }] : combineEvidence("accommodation").flatMap((option) => {
    const id = prefix(option);
    const problem = issue(option) ?? (option.checkIn !== trip.startDate || option.checkOut !== trip.endDate ? "stay_dates_mismatch"
      : people === null ? "traveller_count_required"
      : option.rooms * option.occupancyPerRoom < people ? "insufficient_room_capacity"
      : trip.accommodationStyle && option.style?.toLowerCase() !== trip.accommodationStyle.toLowerCase() ? "accommodation_style_mismatch" : null);
    if (problem) return reject("accommodation", id, problem);
    const quantity = { per_room_per_night: option.rooms * nights, per_room_per_stay: option.rooms, per_night: nights, party: 1 };
    const parts = option.price ? [evidence(option.price, quantity[option.price.scope], option.source, option.validUntil)] : [];
    if (option.price && option.extraFeesMinor !== undefined) {
      parts.push(evidence({ amountMinor: option.extraFeesMinor, scope: "party" }, 1, option.source, option.validUntil));
    }
    return [{
      id, rooms: option.rooms,
      line: breakdownLine("accommodation", option.label, parts, option.kind,
        option.taxesIncluded === true || option.extraFeesMinor !== undefined, [option.source]),
    }];
  });

  const expenses = categories.slice(2).map((category) => {
    const expense = options.expenses?.find((option) => option.category === category);
    if (!expense && category === "activities" && options.eventIds?.length) {
      const admission = (trusted.admissions ?? []).filter((quote) => options.eventIds.includes(quote.eventId)
        && quote.date >= trip.startDate && quote.date <= trip.endDate && !issue(quote) && quote.price
        && (quote.price.scope !== "per_traveller" || people !== null));
      const parts = admission.map((quote) => evidence(quote.price, quote.price.scope === "per_traveller" ? people : 1, quote.source, quote.validUntil, quote.eventId, quote.date));
      return breakdownLine(category, "Selected event admissions", parts, "provider_quote", false);
    }
    const price = expense?.price;
    if (price && price.currency !== currency) reject(category, category, "currency_mismatch");
    const quantity = price?.scope === "per_traveller" ? people : 1;
    const parts = price?.currency === currency && quantity !== null ? [evidence(price, quantity, userSource)] : [];
    return breakdownLine(category, category.replaceAll("_", " "), parts, "user_provided");
  });

  const candidates = [];
  const journeysToScore = travel.length ? travel : [{ id: null, mode: null, duration: null, line: unknown("intercity_transport", "Intercity cost unavailable") }];
  const staysToScore = lodging.length ? lodging : [{ id: null, rooms: null, line: unknown("accommodation", "Accommodation cost unavailable") }];
  for (const route of journeysToScore) {
    for (const stay of staysToScore) {
      signal?.throwIfAborted();
      const breakdown = [route.line, stay.line, ...expenses];
      const cost = tripCost(breakdown, budgetMinor);
      candidates.push({
        id: "transport=" + (route.id ?? "-") + ";stay=" + (stay.id ?? "-"),
        transportId: route.id, accommodationId: stay.id, transportMode: route.mode,
        durationSeconds: route.duration,
        ...(route.drivingEstimate && { drivingEstimate: route.drivingEstimate }),
        direction, nights: stay.id === "lodging_not_needed" ? 0 : nights, rooms: stay.rooms,
        breakdown, ...cost,
      });
    }
  }

  const coverageKey = (candidate) => candidate.breakdown.map(({ complete }) => Number(complete)).join("");
  const rank = (a, b) => compare(a.knownSubtotalMinor === null, b.knownSubtotalMinor === null)
    || compare(a.unavailableCategories.length, b.unavailableCategories.length)
    || compare(a.knownSubtotalMinor ?? Infinity, b.knownSubtotalMinor ?? Infinity)
    || compare(a.durationSeconds ?? Infinity, b.durationSeconds ?? Infinity) || compare(a.id, b.id);
  const comparable = candidates.filter((candidate) => people !== null && candidate.knownSubtotalMinor !== null
    && candidate.breakdown[0].complete && candidate.breakdown[1].complete);
  const recommendation = comparable.toSorted(rank)[0];
  const baseline = recommendation && comparable.find((candidate) => coverageKey(candidate) === coverageKey(recommendation));
  const ranked = candidates.toSorted(rank);
  const selected = recommendation ?? ranked[0];
  const reported = [selected, ...ranked.filter((candidate) => candidate.id !== selected.id)].slice(0, maxReportedCandidates);
  if (baseline && !reported.includes(baseline)) reported[reported.length - 1] = baseline;
  const savingsMinor = baseline && baseline.id !== recommendation.id
    ? baseline.knownSubtotalMinor - recommendation.knownSubtotalMinor : null;
  const tradeOffs = savingsMinor > 0 ? [
    ...(baseline.transportId !== recommendation.transportId ? ["The recommendation changes the intercity option. Compare route time and fare certainty."] : []),
    ...(baseline.accommodationId !== recommendation.accommodationId ? ["The recommendation changes accommodation under the same dates and occupancy requirements."] : []),
  ] : [];

  const coverage = selected.pricingCoverage;
  return validateAgentResult({
    agent: "budget", status: coverage === "complete" ? "success" : "partial", collectedAt: stamp, sources: [estimateSource],
    ...(coverage !== "complete" && { reason: { code: "incomplete_budget", message: "Some trip costs could not be priced." } }),
    assumptions: [
      "All totals use the selected currency and represent the travelling party.",
      ...(driving.length ? ["Driving uses the supplied fuel, mileage and vehicle assumptions."] : []),
      ...(driving.length && direction === "return" ? ["Driving return estimates model the same distance and additional charge in both directions."] : []),
    ],
    limitations: [
      "Prices do not guarantee availability or booking.",
      ...(selected.knownSubtotalMinor === null && selected.breakdown.some(({ amountMinor }) => amountMinor !== null)
        ? ["The known subtotal exceeds the supported minor-unit range."] : []),
      ...(!recommendation ? ["Comparable transport and accommodation prices and a traveller count are needed for a recommendation."] : []),
    ],
    data: {
      items: selected.breakdown.map((item) => ({ label: item.label, price: addable(item.amountMinor, currency) })),
      total: addable(selected.totalMinor, currency),
      details: {
        currency, travellerCount: people, budgetMinor, candidates: reported, evaluatedCount: candidates.length, rejected,
        recommendationId: recommendation?.id ?? null, baselineId: baseline?.id ?? null, savingsMinor, tradeOffs, coverage,
      },
    },
  });
}
