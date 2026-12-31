import { createHash } from "node:crypto";
import { getPlaces, sortPlaces } from "../agents/GooglePlaces.js";
import { readEnv } from "../config/env.js";
import { activityCandidate } from "../domain/trip/itineraryContracts.js";
import { collectedSource } from "../domain/trip/results.js";
import { readProviders } from "../config/providers.js";
import { openTripMapAttribution, searchOpenTripMap } from "./openTripMap.js";
import { providerDeadline } from "../utils/providerHttp.js";

const types = { tourist_attraction: "attraction", museum: "attraction", restaurant: "meal", lodging: "accommodation" };
const indoor = new Set(["museum", "art_gallery", "aquarium"]);
const outdoor = new Set(["park", "zoo", "campground"]);

export function suppliedCandidates(options, stamp) {
  const source = collectedSource("User", "itinerary_candidates", stamp);
  return (options.candidates ?? []).map((candidate) => ({
    ...candidate, id: "user:" + candidate.id, source, evidence: "caller",
  }));
}

export function eventReference(event) {
  const identity = [event.source.provider, event.source.dataset, event.id ?? event.name, event.startsAt ?? event.date, event.localTime ?? ""];
  return "event:" + createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24);
}

const trimAddress = (address, fallback) => (typeof address === "string" && address.trim() ? address : fallback).slice(0, 160).trim();

function mapPlace(row, type, source) {
  if (typeof row?.place_id !== "string" || !row.place_id || typeof row.name !== "string" || ["CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"].includes(row.business_status)) return null;
  const tags = Array.isArray(row.types) ? [...new Set(row.types.filter((item) => typeof item === "string" && /^[a-z_]{1,30}$/.test(item)))] : [];
  const title = row.name.slice(0, 160).trim();
  const { lat, lng } = row.geometry?.location ?? {};
  const coordinates = Number.isFinite(lat) && Number.isFinite(lng) ? { latitude: lat, longitude: lng } : undefined;
  const candidate = {
    id: "google:" + row.place_id, title, kind: types[type],
    setting: tags.some((item) => outdoor.has(item)) ? "outdoor" : tags.some((item) => indoor.has(item)) ? "indoor" : "unknown",
    location: { name: trimAddress(row.vicinity, title), ...(coordinates && { coordinates }) },
    tags: tags.slice(0, 4), evidence: "provider", source,
  };
  const { value, error } = activityCandidate.validate(candidate, { convert: false });
  return error ? null : value;
}

export async function discoverActivityCandidates({ coordinates, supplied = [], lodgingCovered = false }, {
  signal, places = getPlaces, key = readEnv("GOOGLE_MAPS_API_KEY"), openPlaces = searchOpenTripMap,
} = {}) {
  if (readProviders().zeroCost) {
    if (!coordinates || !readEnv("OPENTRIP_API_KEY")) return { candidates: [], warnings: ["OpenTripMap discovery needs a destination point and a configured key."] };
    const rows = await openPlaces({ lat: coordinates.latitude, lon: coordinates.longitude, limit: 12 }, { signal });
    const source = collectedSource("OpenTripMap", "poi_radius");
    const candidates = rows.map((row) => ({
      id: "opentripmap:" + row.xid, title: row.name.slice(0, 160), kind: "attraction", evidence: "provider", source,
      location: { name: row.name.slice(0, 160), coordinates: { latitude: row.location.lat, longitude: row.location.lng } },
    })).filter((row) => !activityCandidate.validate(row, { convert: false }).error);
    return { candidates: [...new Map(candidates.map((row) => [row.id, row])).values()], warnings: [openTripMapAttribution] };
  }
  if (!coordinates || !key) return { candidates: [], warnings: ["Places discovery needs destination coordinates and Google Places configuration."] };
  const groups = Object.keys(types).filter((type) => {
    if (type === "lodging" && lodgingCovered) return false;
    if (type === "museum") return !supplied.some(({ kind, setting }) => kind === "attraction" && setting === "indoor");
    return !supplied.some(({ kind }) => kind === types[type]);
  });
  const deadline = AbortSignal.timeout(Math.max(1, Math.floor(providerDeadline() / 3)));
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const requests = await Promise.allSettled(groups.map(async (type) => {
    requestSignal.throwIfAborted();
    const rows = await places({
      lat: coordinates.latitude, lng: coordinates.longitude, radius: 5000,
      types: [type], apiKey: key, signal: requestSignal,
    });
    const source = collectedSource("Google Maps", "nearby_search");
    return sortPlaces(rows, "combined").slice(0, 6).map((row) => mapPlace(row, type, source)).filter(Boolean);
  }));
  const unique = new Map();
  for (const request of requests) {
    if (request.status === "fulfilled") {
      for (const candidate of request.value) if (!unique.has(candidate.id)) unique.set(candidate.id, candidate);
    }
  }
  return {
    candidates: [...unique.values()].slice(0, 24),
    warnings: requests.some(({ status }) => status === "rejected") ? ["Some Places lookups failed or timed out."] : [],
  };
}
