import Joi from "joi";
import { calendar, shiftDate } from "../domain/trip/calendar.js";
import { activityCandidate, rankingResponseSchema } from "../domain/trip/itineraryContracts.js";
import { inclusiveTripDays } from "../domain/trip/primitives.js";
import { itineraryToolInputSchema } from "../domain/trip/request.js";
import { collectedSource, validateAgentResult } from "../domain/trip/results.js";
import { eventReference, suppliedCandidates } from "../services/activityCandidates.js";
import { generateItineraryJson } from "../services/geminiItinerary.js";
import { multiplyMinor, subtotalMinor } from "../services/travelCost.js";

const dayEnd = 1440;
const windows = [[600, 720], [840, 960], [1080, 1200]];
const pad = (n) => String(n).padStart(2, "0");
const clockText = (minute) => pad(Math.floor(minute / 60)) + ":" + pad(minute % 60);
const minuteOf = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];
const maxLocalVisits = 4;
const trim = (text, max) => text.slice(0, max).trim();

export function itineraryInputForTrip(request) {
  const { destination, startDate, endDate, timeZone, travellerCount, currency, preferences, itineraryOptions, totalBudget, budgetOptions } = request;
  return {
    destination, startDate, endDate, currency, itineraryOptions,
    ...(budgetOptions?.journeyDirection === "return" && { returnJourney: true }),
    ...(timeZone && { timeZone }), ...(travellerCount !== undefined && { travellerCount }),
    ...(preferences?.interests && { interests: preferences.interests }), ...(totalBudget && { totalBudget }),
  };
}

function effectiveResult(agent, results) {
  const result = results[agent];
  if (!result) return null;
  if (result.agent !== agent) throw new TypeError("Unexpected itinerary context result.");
  return validateAgentResult(result);
}

export function selectedBudgetCandidate(budget) {
  const details = budget?.data?.details;
  return details?.candidates.find(({ id }) => id === details.recommendationId) ?? details?.candidates[0];
}

function journeyFor(trip, maps, selected, needsJourney, zone) {
  const routes = maps?.data?.alternatives ?? [];
  const route = selected?.transportId ? routes.find(({ id }) => "route:" + id === selected.transportId) : routes[0];
  const direction = selected?.direction ?? null;
  const duration = route?.durationSeconds ?? (direction === "one_way" ? selected?.durationSeconds : null) ?? null;
  const { outboundDepartureAt, arrivalAt, returnDepartureAt } = trip.itineraryOptions.journey ?? {};
  const guessed = outboundDepartureAt && duration !== null && duration <= 31 * 86400
    ? Date.parse(outboundDepartureAt) + Math.ceil(duration * 1000) : NaN;
  const inferred = Number.isFinite(guessed) && Number.isFinite(new Date(guessed).getTime())
    ? new Date(guessed).toISOString() : null;
  const arrival = arrivalAt ?? inferred;
  const returning = Boolean(returnDepartureAt || trip.returnJourney || direction === "return");
  const travelling = Boolean(needsJourney || route || selected?.transportMode || outboundDepartureAt || arrival);
  const arrivalDate = trip.timeZone && arrival ? zone.dateAt(Date.parse(arrival)) : trip.startDate;
  const returnDate = trip.timeZone && returnDepartureAt ? zone.dateAt(Date.parse(returnDepartureAt)) : trip.endDate;
  return {
    travelling, returning, arrivalDate, returnDate,
    info: {
      routeId: route?.id ?? null, mode: route?.transportMode ?? selected?.transportMode ?? null,
      ...(route?.source && { source: route.source }),
      durationSeconds: duration, arrivalAt: arrival ?? null, returnDepartureAt: returnDepartureAt ?? null,
      arrivalEvidence: arrivalAt ? "caller" : inferred ? "estimated_from_route" : "unknown",
    },
  };
}

function buildDays(trip, journey, weather, localMinute) {
  const count = inclusiveTripDays(trip.startDate, trip.endDate);
  return Array.from({ length: count }, (_, index) => {
    const date = shiftDate(trip.startDate, index);
    const row = weather?.data?.days.find((item) => item.date === date);
    const forecast = row?.kind === "forecast";
    const rain = forecast && /\b(?:rain|rainy|drizzle|showers?|thunderstorms?)\b/i.test(row.description);
    const weatherStatus = rain ? "rain_forecast" : forecast ? "other_forecast" : row ? "climate_estimate" : "unavailable";
    const arrivalDay = journey.travelling && date <= journey.arrivalDate;
    const returnDay = journey.returning && date >= journey.returnDate;
    const arrivalLimit = arrivalDay && date === journey.arrivalDate && trip.timeZone && journey.info.arrivalAt
      ? localMinute(Date.parse(journey.info.arrivalAt), true) : dayEnd;
    const returnLimit = returnDay && date === journey.returnDate && trip.timeZone && journey.info.returnDepartureAt
      ? localMinute(Date.parse(journey.info.returnDepartureAt)) : 0;
    return {
      date, dayNumber: index + 1, weather: weatherStatus,
      ...(row && weather.sources.at(-1) && { weatherSource: weather.sources.at(-1) }),
      travel: arrivalDay && returnDay ? "arrival_and_return" : arrivalDay ? "arrival_day" : returnDay ? "return_day" : "none",
      range: [arrivalDay ? arrivalLimit : 0, returnDay ? returnLimit : dayEnd], blocks: [], activities: [],
    };
  });
}

function available(day, period) {
  return period[0] >= day.range[0] && period[1] <= day.range[1] && !day.blocks.some((block) => overlaps(period, block));
}

function recordEvents(days, events, timeZone, zone, localMinute, unscheduled, add) {
  const rows = (events?.data?.events ?? []).slice(0, 50).map((event) => {
    const useInstant = Boolean(timeZone && event.startsAt);
    const started = useInstant ? Date.parse(event.startsAt) : NaN;
    const date = useInstant ? zone.dateAt(started) : event.date;
    const minute = useInstant ? localMinute(started) : event.localTime ? minuteOf(event.localTime) : null;
    const ended = useInstant && event.endsAt ? Date.parse(event.endsAt) : NaN;
    return { event, date, minute, started, ended };
  }).sort((a, b) => a.date.localeCompare(b.date) || (a.minute ?? dayEnd) - (b.minute ?? dayEnd));
  const seen = new Set();

  for (const { event, date, minute, started, ended } of rows) {
    const id = eventReference(event);
    if (seen.has(id)) continue;
    seen.add(id);
    const actualEnd = Number.isFinite(ended) && ended > started;
    const endDate = actualEnd ? zone.dateAt(ended) : date;
    const endMinute = actualEnd ? localMinute(ended, true) : dayEnd;
    const day = days.find((item) => item.date === date);
    const end = actualEnd && endDate === date && endMinute > minute ? endMinute : dayEnd;
    const window = minute === null ? null : [minute, end];
    if (day && !window) unscheduled.push({ referenceId: id, reason: "event_time_unknown" });
    let included = false;
    if (day && window) {
      if (!available(day, window) || day.activities.length >= maxLocalVisits) {
        unscheduled.push({ referenceId: id, reason: "event_schedule_conflict" });
        continue;
      }
      const actualDuration = actualEnd ? Math.ceil((ended - started) / 60000) : 0;
      const { venue } = event;
      included = add(day, window, {
        title: trim(event.name, 240), referenceId: id, kind: "event", setting: "unknown", source: event.source,
        ...(venue?.name || venue?.coordinates ? { location: {
          name: trim(venue.name ?? event.name, 160), ...(venue.coordinates && { coordinates: venue.coordinates }),
        } } : {}),
        ...(event.startsAt && { startsAt: event.startsAt }), ...(event.endsAt && { endsAt: event.endsAt }),
        ...(actualDuration > 0 && actualDuration <= dayEnd && { durationMinutes: actualDuration }),
        openingHours: "event_listing",
        schedule: { start: clockText(minute), end: actualEnd ? clockText(end) : null, basis: "event_listing" },
      }, event);
    }
    if (included && actualEnd && endDate > date) {
      for (const later of days.filter((item) => item.date > date && item.date <= endDate)) {
        const upper = later.date === endDate ? endMinute : dayEnd;
        if (upper > 0) later.blocks.push([0, upper]);
      }
    }
  }
}

function createCostTracker(trip, budget, selected, events) {
  const currency = trip.currency;
  const matching = !budget?.data?.details || budget.data.details.currency === currency;
  const priced = matching ? selected : null;
  const knownBaseMinor = priced?.knownSubtotalMinor ?? null;
  const limitMinor = trip.totalBudget?.amountMinor ?? (matching ? budget?.data?.details?.budgetMinor : null) ?? null;
  const admissions = priced?.breakdown.find(({ category }) => category === "activities")?.evidence ?? [];
  let additionalKnownMinor = 0;
  let knownActivity = false;
  let missing = false;
  let excluded = false;

  function estimate(candidate, event) {
    const admission = event?.id && events?.data?.events.filter(({ id }) => id === event.id).length === 1
      ? admissions.find(({ referenceId, referenceDate }) => referenceId === event.id && referenceDate === event.date) : undefined;
    const price = candidate?.price;
    const quantity = price?.scope === "per_traveller" ? trip.travellerCount : 1;
    const partyAmountMinor = admission ? multiplyMinor(admission.amountMinor, admission.quantity)
      : price?.currency === currency && quantity !== undefined ? multiplyMinor(price.amountMinor, quantity) : null;
    return {
      partyAmountMinor, currency, countedInBudget: Boolean(admission),
      priceType: partyAmountMinor === null ? "unavailable" : admission ? "provider_quote" : "user_provided",
      ...(admission?.source ? { source: admission.source } : candidate?.price && { source: candidate.source }),
      ...(admission?.validUntil && { validUntil: admission.validUntil }),
    };
  }

  function addPrice(evidence) {
    const { partyAmountMinor, countedInBudget } = evidence;
    if (partyAmountMinor === null) missing = true;
    if (countedInBudget || !partyAmountMinor) {
      if (partyAmountMinor !== null) knownActivity = true;
      return true;
    }
    const next = subtotalMinor([additionalKnownMinor, partyAmountMinor]);
    const lower = next === null ? null : subtotalMinor([knownBaseMinor, next]);
    if (lower === null || (limitMinor !== null && lower > limitMinor)) {
      excluded = true;
      return false;
    }
    additionalKnownMinor = next;
    knownActivity = true;
    return true;
  }

  return {
    estimate, addPrice,
    report(hasVisits) {
      const lower = subtotalMinor([knownBaseMinor, additionalKnownMinor]);
      const known = knownBaseMinor !== null || knownActivity;
      const complete = priced?.pricingCoverage === "complete" && hasVisits && !missing && !excluded;
      const feasibility = known && limitMinor !== null && lower !== null && lower > limitMinor ? "estimated_above_budget"
        : !complete ? "unknown" : limitMinor === null ? "budget_not_set" : "estimated_within_budget";
      return {
        currency, candidateId: priced?.id ?? null, knownBaseMinor, additionalKnownMinor, limitMinor,
        coverage: complete ? "complete" : known ? "partial" : "unavailable", feasibility,
      };
    },
  };
}

async function offerRanking(trip, days, candidates, { aiEnabled, generate, signal }) {
  if (!trip.itineraryOptions.aiAssisted) return { assistance: "deterministic", ranks: new Map() };
  if (!aiEnabled || !candidates.length) return { assistance: "deterministic_fallback", ranks: new Map() };
  const interests = trip.interests ?? [];
  const entries = candidates.slice(0, 20).map((candidate, index) => ({
    key: "c" + (index + 1), candidate,
  }));
  try {
    const response = await generate({
      instruction: "Rank available opaque candidate IDs on valid trip dates. Use only the supplied numeric and category data. Do not write prose, times, prices, or new IDs. Weather, travel windows and event blocks constrain preferences.",
      data: {
        days: days.map(({ date, weather, range, blocks }) => ({ date, weather, range, blocks })),
        candidates: entries.map(({ key, candidate }) => ({
          id: key, kind: candidate.kind, setting: candidate.setting ?? "unknown",
          interestMatches: interestScore(candidate, interests),
          ...(candidate.visitDate && { date: candidate.visitDate }),
        })),
      },
      schema: rankingResponseSchema,
    }, { signal });
    const { ranking } = Joi.attempt(response, rankingResponseSchema, { convert: false });
    const ranks = new Map();
    for (const [index, suggestion] of ranking.entries()) {
      const entry = entries.find(({ key }) => key === suggestion.id);
      const day = days.find(({ date }) => date === suggestion.date);
      if (!entry || !day || !windows.some((period) => available(day, period))
          || (entry.candidate.visitDate && entry.candidate.visitDate !== day.date)) throw new Error("Invalid itinerary ranking.");
      ranks.set(entry.candidate.id, { date: day.date, index });
    }
    if (!ranks.size) throw new Error("Empty itinerary ranking.");
    return { assistance: "ai_assisted", ranks };
  } catch {
    return { assistance: "deterministic_fallback", ranks: new Map() };
  }
}

function interestScore(candidate, interests) {
  const terms = [candidate.title, ...(candidate.tags ?? [])].join(" ").toLowerCase();
  return interests.filter((interest) => terms.includes(interest.toLowerCase())).length;
}

function chooseWindow(candidate, period) {
  const start = Math.max(period[0], candidate.window ? minuteOf(candidate.window.start) : 0);
  const end = Math.min(period[1], candidate.window ? minuteOf(candidate.window.end) : dayEnd);
  if (end <= start || (candidate.durationMinutes && end - start < candidate.durationMinutes)) return null;
  return [start, candidate.durationMinutes ? start + candidate.durationMinutes : end];
}

export async function getItinerary(input, {
  results = {}, candidates = [], discoveryWarnings = [], resolvedDestination, needsJourney = false,
  aiEnabled = false, generate = generateItineraryJson, signal, now = Date.now,
} = {}) {
  signal?.throwIfAborted();
  const trip = Joi.attempt(input, itineraryToolInputSchema, { convert: false });
  const stamp = new Date(now()).toISOString();
  const { itineraryOptions: options, timeZone } = trip;
  const maps = effectiveResult("maps", results);
  const weather = effectiveResult("weather", results);
  const events = effectiveResult("events", results);
  const budget = effectiveResult("budget", results);
  const selected = selectedBudgetCandidate(budget);
  const placeList = Joi.attempt(candidates, Joi.array().items(activityCandidate).max(24), { convert: false });
  const catalogue = [...new Map([...suppliedCandidates(options, stamp), ...placeList].map((place) => [place.id, place])).values()];
  const zone = calendar(timeZone);
  const formatter = timeZone ? new Intl.DateTimeFormat("en-GB", {
    timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }) : null;
  const localMinute = (time, ceiling = false) => {
    const parts = Object.fromEntries(formatter.formatToParts(time).map(({ type, value }) => [type, value]));
    return Number(parts.hour) * 60 + Number(parts.minute) + Number(ceiling && (Number(parts.second) > 0 || time % 1000 !== 0));
  };
  const journey = journeyFor(trip, maps, selected, needsJourney, zone);
  const days = buildDays(trip, journey, weather, localMinute);
  const unscheduled = [];
  const tracker = createCostTracker(trip, budget, selected, events);
  const used = new Set();
  const rejected = new Set();
  const maxVisits = options.maxActivitiesPerDay ?? 3;

  function include(day, period, activity, event, candidate) {
    const priced = tracker.estimate(candidate, event);
    if (!tracker.addPrice(priced)) {
      unscheduled.push({ referenceId: activity.referenceId, reason: "known_cost_exceeds_budget" });
      rejected.add(activity.referenceId);
      return false;
    }
    day.activities.push({ ...activity, priceEvidence: priced });
    day.blocks.push(period);
    used.add(activity.referenceId);
    return true;
  }

  recordEvents(days, events, timeZone, zone, localMinute, unscheduled, (day, period, activity, event) => {
    if (day.activities.length >= maxVisits) {
      unscheduled.push({ referenceId: activity.referenceId, reason: "daily_limit" });
      return false;
    }
    return include(day, period, activity, event);
  });
  const flexible = catalogue.filter(({ kind }) => kind !== "accommodation");
  const { assistance, ranks } = await offerRanking(trip, days, flexible, { aiEnabled, generate, signal });
  signal?.throwIfAborted();

  for (const day of days) {
    for (const period of windows) {
      if (day.activities.length >= maxVisits) break;
      const score = (item) => {
        const rank = ranks.get(item.id);
        const rainy = day.weather === "rain_forecast" ? item.setting === "indoor" ? 100 : item.setting === "outdoor" ? -100 : 0 : 0;
        return rainy + interestScore(item, trip.interests ?? []) * 4 + (rank?.date === day.date ? (20 - rank.index) / 20 : 0);
      };
      const eligible = flexible.filter((item) => !used.has(item.id) && !rejected.has(item.id)
        && (!item.visitDate || item.visitDate === day.date)
        && !(day.weather === "rain_forecast" && item.setting === "outdoor" && !item.visitDate
          && days.some((later) => later.date > day.date && later.weather === "other_forecast"
            && windows.some((window) => available(later, window))))
        && (item.kind !== "meal" || !day.activities.some(({ kind }) => kind === "meal")));
      for (const item of eligible.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))) {
        const window = chooseWindow(item, period);
        if (!window || !available(day, window)) continue;
        const activity = {
          ...item, referenceId: item.id, setting: item.setting ?? "unknown",
          openingHours: item.window ? "caller_window" : "unknown",
          schedule: { start: clockText(window[0]), end: clockText(window[1]), basis: "suggested" },
        };
        const { id, evidence, tags, visitDate, window: preferred, price, ...publicFields } = activity;
        if (include(day, window, publicFields, undefined, item)) break;
      }
    }
    day.activities.sort((a, b) => a.schedule.start.localeCompare(b.schedule.start));
  }
  for (const item of flexible) {
    if (!used.has(item.id) && !rejected.has(item.id)) unscheduled.push({ referenceId: item.id, reason: "no_compatible_window" });
  }

  const cost = tracker.report(used.size > 0);
  const stayLine = selected?.breakdown.find(({ category }) => category === "accommodation");
  const stay = catalogue.find(({ kind }) => kind === "accommodation");
  const accommodation = selected?.accommodationId === "lodging_not_needed" ? null
    : selected?.accommodationId && stayLine ? {
      referenceId: selected.accommodationId, title: stayLine.label, basis: "budget_evidence",
      nights: selected.nights, rooms: selected.rooms, ...(stayLine.sources[0] && { source: stayLine.sources[0] }),
    } : stay ? { referenceId: stay.id, title: stay.title, basis: "candidate", source: stay.source } : null;
  const limitations = [
    "Suggested windows are not reservations. Local transfers and opening hours need confirmation.",
    ...(!events?.data ? ["Event listings were unavailable for this run."] : []),
    ...(days.some(({ weather }) => weather === "unavailable") ? ["Some dates have no weather evidence."] : []),
    ...(!trip.timeZone ? ["Destination timezone is unknown. UTC travel and event instants are not used as local clock times."] : []),
    ...(journey.travelling && !journey.info.arrivalAt ? ["Arrival time is unknown. The arrival day is left available for travel."] : []),
    ...(journey.returning && !journey.info.returnDepartureAt ? ["Return departure is unknown. The final day is left available for travel."] : []),
    ...(days.some((day) => !day.activities.length) ? ["Some dates have no activities supported by the available evidence or time windows."] : []),
    ...(["unknown", "estimated_above_budget"].includes(cost.feasibility) ? ["The available prices do not establish an affordable full itinerary."] : []),
  ];
  const partial = days.some((day) => !day.activities.length || ["unavailable", "climate_estimate"].includes(day.weather))
    || unscheduled.length > 0 || cost.coverage !== "complete" || cost.feasibility === "estimated_above_budget";
  const influences = {
    weather: days.some(({ weather }) => weather !== "unavailable"), maps: Boolean(journey.info.routeId),
    events: Boolean(events?.data?.events.length), budget: Boolean(selected), preferences: Boolean(trip.interests?.length),
  };
  return validateAgentResult({
    agent: "itinerary", status: partial ? "partial" : "success", collectedAt: stamp,
    sources: [collectedSource("MaestroMap", "dated_itinerary_planner", stamp),
      ...[weather, maps, events, budget].flatMap((result) => result?.sources ?? []).slice(0, 16)],
    ...(partial && { reason: { code: "incomplete_itinerary", message: "Some scheduling or pricing evidence is incomplete." } }),
    ...(selected && budget.assumptions?.length && { assumptions: budget.assumptions.slice(0, 4) }),
    limitations, warnings: discoveryWarnings,
    data: {
      days: days.map(({ range, blocks, ...day }) => day),
      details: {
        destination: resolvedDestination ? { name: resolvedDestination.name, coordinates: resolvedDestination.coordinates } : trip.destination,
        timeZone: timeZone ?? null, scheduleType: "suggested",
        assistance, transport: journey.info, accommodation, budget: cost,
        influencedBy: Object.keys(influences).filter((key) => influences[key]), unscheduled: unscheduled.slice(0, 60),
        decisions: [
          "Timed listings and known travel windows take precedence over flexible visits.",
          ...(days.some(({ weather }) => weather === "rain_forecast") ? ["Indoor candidates take priority on dates with forecast rain."] : []),
          ...(days.some(({ weather }) => weather === "climate_estimate") ? ["Historical climate averages are shown without treating them as forecasts."] : []),
          ...(selected ? ["The plan reuses the selected budget candidate's costs without recalculating transport or accommodation."] : []),
          ...(assistance === "deterministic_fallback" ? ["Deterministic scheduling was used when AI ranking was disabled or unavailable."] : []),
        ],
      },
    },
  });
}
