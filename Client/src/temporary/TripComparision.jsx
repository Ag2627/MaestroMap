import { apiPost } from "../lib/api";
import { useState, useRef } from "react";
import { useJsApiLoader, Autocomplete } from "@react-google-maps/api";
import { useAuth } from "../context/AuthContext";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import TripResult from "./TripResult";

const libraries = ["places"];
const inputClass = "w-full p-3 border border-orange-300 rounded-lg focus:ring-2 focus:ring-orange-400";
const modes = {
  DRIVE: "Drive", TRANSIT: "Public transport", BICYCLE: "Cycle", WALK: "Walk", TWO_WHEELER: "Two-wheeler", FLIGHT: "Fly",
};

function PlaceField({ name, label, value, onChange, isLoaded, city }) {
  const autocomplete = useRef(null);
  const input = <input id={name} className={inputClass} value={value.name} required maxLength={160}
    onChange={(event) => onChange({ name: event.target.value })} />;
  return (
    <div className="space-y-2">
      <label htmlFor={name} className="font-medium text-gray-700">{label}</label>
      {isLoaded ? <Autocomplete onLoad={(instance) => { autocomplete.current = instance; }}
        options={{ ...(city && { types: ["(cities)"] }), fields: ["formatted_address", "geometry", "name"] }}
        onPlaceChanged={() => {
          const place = autocomplete.current?.getPlace();
          const point = place?.geometry?.location;
          const label = place?.formatted_address || place?.name;
          if (point && label) onChange({ name: label, coordinates: { latitude: point.lat(), longitude: point.lng() } });
        }}>{input}</Autocomplete> : input}
    </div>
  );
}

function Field({ label, name, value, change, children, ...props }) {
  return (
    <div className="space-y-2">
      <label htmlFor={name} className="font-medium text-gray-700">{label}</label>
      {children ? <select id={name} className={inputClass} value={value} onChange={change} {...props}>{children}</select>
        : <input id={name} className={inputClass} value={value} onChange={change} {...props} />}
    </div>
  );
}

function scaledInteger(value, decimals = 2) {
  if (!value.trim()) return undefined;
  const pattern = new RegExp("^(\\d+)(?:\\.(\\d{1," + decimals + "}))?$");
  const [, whole, fraction = ""] = pattern.exec(value.trim()) ?? [];
  if (!whole || whole.length > 16) throw new Error("Use a non-negative amount within the supported range.");
  const number = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (number > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("The entered amount is too large.");
  return Number(number);
}

function comparisonRequest({ origin, destinations, fields }) {
  const { startDate, endDate, people, mode, priority, weather, direction } = fields;
  const total = scaledInteger(fields.budget);
  const fuel = mode === "DRIVE" ? scaledInteger(fields.fuel) : undefined;
  const mileage = mode === "DRIVE" ? scaledInteger(fields.mileage, 3) : undefined;
  const hasDriving = mode === "DRIVE" && [fields.fuel, fields.mileage, fields.vehicles, fields.toll0, fields.toll1].some(Boolean);
  if (hasDriving && (fuel === undefined || !mileage || !Number(fields.vehicles))) {
    throw new Error("Enter fuel price, positive mileage, and vehicle count together.");
  }
  const interests = fields.interests.split(",").map((term) => term.trim()).filter(Boolean);
  return {
    origin, startDate, endDate, travellerCount: Number(people), currency: "INR",
    transportModes: [mode], priority, journeyDirection: direction,
    ...(weather && { weatherPreference: weather }),
    ...(total !== undefined && { totalBudget: { amountMinor: total } }),
    ...(interests.length && { preferences: { interests: [...new Set(interests)] } }),
    ...(mode === "DRIVE" && hasDriving && { driving: { currency: "INR", fuelMinorPerLitre: fuel, mileageMetresPerLitre: mileage, vehicles: Number(fields.vehicles) } }),
    destinations: destinations.map((location, index) => {
      const fare = mode === "DRIVE" && hasDriving ? undefined : scaledInteger(fields["fare" + index]);
      const toll = mode === "DRIVE" && hasDriving ? scaledInteger(fields["toll" + index]) : undefined;
      return {
        location,
        ...(fare !== undefined && { priceEvidence: { transport: [{
          id: "party-fare", label: "Your transport estimate", mode, direction, departureDate: startDate,
          ...(direction === "return" && { returnDate: endDate }),
          price: { currency: "INR", amountMinor: fare, scope: "party" },
        }] } }),
        ...(toll !== undefined && { priceEvidence: { additionalMinorPerVehicleJourney: toll } }),
      };
    }),
  };
}

export default function TripComparator() {
  const { user } = useAuth();
  const { isLoaded } = useJsApiLoader({ googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY, libraries });
  const [origin, setOrigin] = useState({ name: "" });
  const [first, setFirst] = useState({ name: "" });
  const [second, setSecond] = useState({ name: "" });
  const [fields, setFields] = useState({
    startDate: "", endDate: "", people: "", mode: "DRIVE", direction: "one_way",
    budget: "", priority: "balanced", weather: "", interests: "",
    fuel: "", mileage: "", vehicles: "", fare0: "", fare1: "", toll0: "", toll1: "",
  });
  const [comparison, setComparison] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const inFlight = useRef(false);
  const field = (name) => ({ name, value: fields[name], change: (event) => setFields((old) => ({ ...old, [name]: event.target.value })) });

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setIsLoading(true);
    setError(null);
    setComparison(null);
    try {
      const request = comparisonRequest({ origin, destinations: [first, second], fields });
      setComparison((await apiPost("/trip/compare", request)).comparison);
    } catch (error) {
      setError(error.message);
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-gray-100 p-6 flex items-center justify-center">
        <div className="text-center bg-white p-10 rounded-lg shadow-lg">
          <h1 className="text-3xl font-bold text-gray-800 mb-4">Sign in to compare destinations</h1>
          <Link to="/signin"><Button>Sign In</Button></Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-orange-50/50 p-4 sm:p-6 lg:p-8 font-sans">
      <div className="max-w-6xl mx-auto space-y-8">
        <h1 className="text-center text-4xl md:text-5xl font-bold bg-gradient-to-r from-orange-500 to-orange-700 bg-clip-text text-transparent">Destination Comparison</h1>
        <form onSubmit={submit} className="shadow-lg bg-white/90 border border-orange-200 rounded-xl p-6">
          <fieldset disabled={isLoading} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <PlaceField name="origin" label="Origin" value={origin} onChange={setOrigin} isLoaded={isLoaded} />
              <PlaceField name="destination-a" label="First destination" value={first} onChange={setFirst} isLoaded={isLoaded} city />
              <PlaceField name="destination-b" label="Second destination" value={second} onChange={setSecond} isLoaded={isLoaded} city />
              <Field {...field("startDate")} label="Start date" type="date" required />
              <Field {...field("endDate")} label="End date" type="date" min={fields.startDate || undefined} required />
              <Field {...field("people")} label="Travellers" type="number" min="1" max="50" step="1" required />
              <Field {...field("mode")} label="Preferred transport">
                {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Field>
              <Field {...field("direction")} label="Journey scope">
                <option value="one_way">One-way</option><option value="return">Return</option>
              </Field>
              <Field {...field("budget")} label="Party budget (₹, optional)" inputMode="decimal" />
              <Field {...field("priority")} label="Comparison priority">
                <option value="balanced">Balanced</option><option value="lower_cost">Lower cost</option>
                <option value="shorter_travel">Shorter travel</option><option value="weather">Preferred weather</option>
                <option value="events">Relevant events</option>
              </Field>
              <Field {...field("weather")} label="Weather preference" required={fields.priority === "weather"}>
                <option value="">No preference</option><option value="less_rain">Fewer forecast rain days</option><option value="warmer">Warmer daytime highs</option>
                <option value="cooler">Cooler daytime highs</option>
              </Field>
              <Field {...field("interests")} label="Interests (optional, comma separated)" maxLength={240} />
            </div>
            <details className="rounded-lg border border-orange-200 p-4">
              <summary className="cursor-pointer font-medium text-orange-900">Add known transport costs</summary>
              {fields.mode === "DRIVE" && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
                  <Field {...field("fuel")} label="Fuel per litre (₹)" inputMode="decimal" />
                  <Field {...field("mileage")} label="Mileage (km/litre)" inputMode="decimal" />
                  <Field {...field("vehicles")} label="Vehicles" type="number" min="1" max="50" step="1" />
                  <Field {...field("toll0")} label="First destination toll per vehicle and leg (₹, enter 0 if none)" inputMode="decimal" />
                  <Field {...field("toll1")} label="Second destination toll per vehicle and leg (₹, enter 0 if none)" inputMode="decimal" />
                </div>
              )}
              {(fields.mode !== "DRIVE" || ![fields.fuel, fields.mileage, fields.vehicles, fields.toll0, fields.toll1].some(Boolean)) && <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
                <Field {...field("fare0")} label="First destination party fare (₹)" inputMode="decimal" />
                <Field {...field("fare1")} label="Second destination party fare (₹)" inputMode="decimal" />
              </div>}
            </details>
            <div className="flex justify-center">
              <button type="submit" className="px-10 py-3 bg-gradient-to-r from-orange-500 to-orange-600 text-white font-bold rounded-lg disabled:opacity-50">
                {isLoading ? "Comparing destinations…" : "Compare destinations"}
              </button>
            </div>
          </fieldset>
        </form>
        {error && <p role="alert" className="p-4 rounded-lg border border-red-300 bg-red-50 text-red-800">{error}</p>}
        {isLoading && <p role="status" className="text-center text-gray-600">Gathering travel evidence for both destinations…</p>}
        {comparison && <TripResult comparison={comparison} />}
      </div>
    </div>
  );
}
