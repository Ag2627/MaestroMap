import { isCalendarDate } from "../utils/calendarEvents.js";

export const mapsLibraries = ["places"];

export const initialPlannerFields = {
  startDate: "", endDate: "", people: "", mode: "DRIVE", secondMode: "", timeZone: "",
  interests: "", accommodationStyle: "", notes: "", budget: false, itinerary: false,
  total: "", direction: "", fare1: "", fare2: "", fareMode1: "", fareMode2: "", fareScope: "party",
  fuel: "", mileage: "", vehicles: "", toll: "", lodgingRate: "", lodgingLabel: "", lodgingNotNeeded: false,
  rooms: "", occupancy: "", taxesIncluded: false, local_transport: "", food: "", activities: "",
  other: "", ideas: "", discover: false, ai: false,
};

export const transportLabels = {
  DRIVE: "Drive", TRANSIT: "Public transport", WALK: "Walk", BICYCLE: "Cycle", TWO_WHEELER: "Two-wheeler", FLIGHT: "Fly",
};

export const expenseLabels = {
  intercity_transport: "Intercity transport", accommodation: "Accommodation",
  local_transport: "Local transport", food: "Food", activities: "Activities", other: "Other expenses",
};
export const optionalExpenses = ["local_transport", "food", "activities", "other"];

export function decimalToInteger(value, places = 2) {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const [whole, fraction = "", ...extra] = trimmed.split(".");
  if (extra.length || !/^\d{1,16}$/.test(whole) ||
      (trimmed.includes(".") && (!/^\d+$/.test(fraction) || fraction.length > places))) {
    throw new Error("Enter a non-negative number with up to " + places + " decimal places.");
  }
  const integer = BigInt(whole + fraction.padEnd(places, "0"));
  if (integer > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The entered amount is too large.");
  return Number(integer);
}

function boundedInteger(value, min, max, label) {
  if (!value?.trim()) return undefined;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(label + " must be a whole number from " + min + " to " + max + ".");
  }
  return Number(value);
}

function limited(value, max, label) {
  const result = value.trim();
  if (result.length > max) throw new Error(label + " is too long.");
  return result;
}

function normalizeLocation(place, label) {
  const name = limited(place.name, 160, label);
  if (!name) throw new Error("Enter a valid " + label.toLowerCase() + ".");
  if (!place.coordinates) return { name };
  const { latitude, longitude } = place.coordinates;
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error("Select a valid " + label.toLowerCase() + " location.");
  }
  return { name, coordinates: { latitude, longitude } };
}

export function tripNights(start, end) {
  if (!isCalendarDate(start) || !isCalendarDate(end)) return null;
  const nights = (Date.parse(end) - Date.parse(start)) / 86400000;
  return nights >= 0 && nights <= 30 ? nights : null;
}

function splitList(value, separator, maxItems, maxLength, label) {
  const items = [...new Set(value.split(separator).map((item) => item.trim()).filter(Boolean))];
  if (items.length > maxItems || items.some((item) => item.length > maxLength)) {
    throw new Error(label + " can include up to " + maxItems + " entries of " + maxLength + " characters each.");
  }
  return items;
}

function budgetOptionsFor(fields, request, nights) {
  const { startDate, endDate, transportModes, travellerCount, preferences } = request;
  const { direction, fuel, mileage, vehicles, toll, fareScope, lodgingRate, lodgingNotNeeded,
    rooms, occupancy, lodgingLabel, taxesIncluded } = fields;
  const price = (amountMinor, scope) => ({ currency: request.currency, amountMinor, scope });
  const options = {};
  if (["one_way", "return"].includes(direction)) options.journeyDirection = direction;
  else if (direction) throw new Error("Select a valid journey direction.");

  const transport = [1, 2].flatMap((index) => {
    const amount = decimalToInteger(fields["fare" + index] ?? "");
    if (amount === undefined) return [];
    const mode = fields["fareMode" + index];
    if (!options.journeyDirection || !transportModes.includes(mode)) {
      throw new Error("Choose a journey direction and an eligible transport mode for each fare.");
    }
    if (!["party", "per_traveller"].includes(fareScope)) throw new Error("Choose how the fare is priced.");
    return [{
      id: "entered-fare-" + index, label: "Your fare option " + index, mode,
      direction, departureDate: startDate, ...(direction === "return" && { returnDate: endDate }),
      price: price(amount, fareScope),
    }];
  });
  if (transport.length) options.transport = transport;

  if (transportModes.includes("DRIVE") && [fuel, mileage, vehicles, toll].some(Boolean)) {
    const fuelMinorPerLitre = decimalToInteger(fuel);
    const mileageMetresPerLitre = decimalToInteger(mileage, 3);
    const vehicleCount = boundedInteger(vehicles, 1, 50, "Vehicle count");
    const additionalMinorPerVehicleJourney = decimalToInteger(toll);
    if (!options.journeyDirection || fuelMinorPerLitre === undefined ||
        !mileageMetresPerLitre || mileageMetresPerLitre > 1_000_000 || vehicleCount === undefined) {
      throw new Error("Driving estimates need a journey direction, fuel price, mileage up to 1000 km/L and vehicle count.");
    }
    options.driving = {
      currency: request.currency, fuelMinorPerLitre, mileageMetresPerLitre, vehicles: vehicleCount,
      ...(additionalMinorPerVehicleJourney !== undefined && { additionalMinorPerVehicleJourney }),
    };
  }

  if (lodgingNotNeeded) options.lodgingNotNeeded = true;
  else if ([lodgingRate, rooms, occupancy, lodgingLabel, taxesIncluded].some(Boolean)) {
    const rate = decimalToInteger(lodgingRate);
    const roomCount = boundedInteger(rooms, 1, 50, "Room count");
    const roomCapacity = boundedInteger(occupancy, 1, 50, "Guests per room");
    if (!nights || rate === undefined || !roomCount || !roomCapacity || !travellerCount) {
      throw new Error("Accommodation pricing needs at least one night, the party size, the rate, room count and room capacity.");
    }
    if (roomCount * roomCapacity < travellerCount) throw new Error("Increase the number of rooms to fit the whole party.");
    options.accommodation = [{
      id: "entered-stay", label: limited(lodgingLabel, 100, "Accommodation name") || "Your accommodation option",
      ...(preferences?.accommodationStyle && { style: preferences.accommodationStyle }),
      checkIn: startDate, checkOut: endDate, rooms: roomCount, occupancyPerRoom: roomCapacity,
      price: price(rate, "per_room_per_night"), ...(taxesIncluded && { taxesIncluded: true }),
    }];
  }

  const expenses = optionalExpenses.flatMap((category) => {
    const amount = decimalToInteger(fields[category] ?? "");
    return amount === undefined ? [] : [{ category, price: price(amount, "party") }];
  });
  if (expenses.length) options.expenses = expenses;
  return options;
}

export function buildPlannerRequest({ origin, destination, fields, capabilities = {} }) {
  const { startDate, endDate, mode, secondMode, people, total, budget, itinerary, discover, ai, timeZone } = fields;
  const nights = tripNights(startDate, endDate);
  if (nights === null) throw new Error("Choose a valid start and end date within a 31-day trip.");
  const travellerCount = boundedInteger(people, 1, 50, "Traveller count");
  const transportModes = [...new Set([mode, secondMode].filter(Boolean))];
  if (!transportModes.length || !transportModes.every((value) => Object.hasOwn(transportLabels, value))) {
    throw new Error("Select a supported transport preference.");
  }
  const request = {
    origin: normalizeLocation(origin, "Origin"), destination: normalizeLocation(destination, "Destination"),
    startDate, endDate, transportModes, currency: "INR",
    ...(travellerCount !== undefined && { travellerCount }),
  };
  const interests = splitList(fields.interests, ",", 10, 80, "Interests");
  const accommodationStyle = limited(fields.accommodationStyle, 80, "Accommodation preference");
  const notes = limited(fields.notes, 400, "Trip notes");
  if (interests.length || accommodationStyle || notes) request.preferences = {
    ...(interests.length && { interests }), ...(accommodationStyle && { accommodationStyle }), ...(notes && { notes }),
  };
  const zone = timeZone.trim();
  if (zone) {
    try {
      if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,99}$/.test(zone)) throw new Error();
      new Intl.DateTimeFormat("en", { timeZone: zone });
    } catch { throw new Error("Enter a destination time zone such as Asia/Kolkata."); }
    request.timeZone = zone;
  }

  if (budget) {
    request.budgetOptions = budgetOptionsFor(fields, request, nights);
    const amountMinor = decimalToInteger(total);
    if (amountMinor !== undefined) request.totalBudget = { amountMinor };
  }
  if (itinerary) {
    const candidates = splitList(fields.ideas, /\r?\n/, 8, 160, "Places to visit");
    request.itineraryOptions = {
      ...(discover && capabilities.placesDiscovery && { discoverPlaces: true }),
      ...(ai && capabilities.aiAssistance && { aiAssisted: true }),
      ...(candidates.length && { candidates: candidates.map((title, index) =>
        ({ id: "your-place-" + (index + 1), title, kind: "attraction" })) }),
    };
  }
  return request;
}

const statusLabels = {
  success: "Complete", partial: "Partial", empty: "No matches", failure: "Unavailable",
  skipped: "Skipped", not_requested: "Not requested",
};

export function plannerActivity(view, results = {}, requested = {}) {
  const agents = Object.entries({ weather: "Weather", maps: "Maps", events: "Events", budget: "Budget", itinerary: "Itinerary" }).map(([id, label]) => {
    const metadata = view?.agents?.[id];
    const optional = (id === "budget" && !requested.budgetOptions) || (id === "itinerary" && !requested.itineraryOptions);
    const status = metadata?.status ?? results[id]?.status ?? (optional ? "not_requested" : null);
    return { id, label, status: statusLabels[status] ?? "Status unavailable" };
  });
  const execution = view?.execution;
  const usedMcp = execution?.mode === "mcp" && Boolean(execution.protocolVersion) &&
    Number.isInteger(execution.mcpInvocations) && execution.mcpInvocations > 0;
  return { agents, usedMcp, direct: execution?.mode === "direct", execution };
}

export function operationGate() {
  let active;
  return {
    begin() {
      if (active) return null;
      const controller = new AbortController();
      active = controller;
      return controller;
    },
    current: (controller) => active === controller,
    finish(controller) { if (active === controller) active = undefined; },
    cancel() {
      const controller = active;
      active = undefined;
      controller?.abort();
    },
  };
}

export function formatPartyMoney(amount, currency) {
  if (amount == null) return "Unavailable";
  const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
  const digits = formatter.resolvedOptions().maximumFractionDigits;
  const absolute = String(Math.abs(amount)).padStart(digits + 1, "0");
  const major = digits ? absolute.slice(0, -digits) + "." + absolute.slice(-digits) : absolute;
  return formatter.format((amount < 0 ? "-" : "") + major);
}

export function formatTravelDuration(seconds) {
  if (seconds == null) return "Duration unavailable";
  const total = Math.round(seconds / 60);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours ? hours + " h " + minutes + " min" : minutes + " min";
}
