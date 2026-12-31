import PlaceField from "../PlaceField";
import { expenseLabels, optionalExpenses, transportLabels, tripNights } from "../../lib/planner";

const inputClass = "w-full rounded-lg border border-orange-200 bg-white px-3 py-2.5 text-gray-900 focus-visible:outline-2 focus-visible:outline-orange-600";
const sectionClass = "rounded-xl border border-orange-200 p-4";
const buttonClass = "rounded-xl bg-orange-600 px-6 py-3 font-semibold text-white hover:bg-orange-700 disabled:opacity-60";

function Field({ name, label, fields, change, children, ...options }) {
  const id = "planner-" + name;
  const common = { id, className: inputClass, value: fields[name] ?? "", onChange: (event) => change(name, event.target.value) };
  return <div className="space-y-2">
    <label htmlFor={id} className="text-sm font-medium text-gray-700">{label}</label>
    {children ? <select {...common} {...options}>{children}</select> : <input {...common} {...options} />}
  </div>;
}

function Toggle({ name, fields, change, children }) {
  return <label className="flex items-start gap-2 text-sm font-medium text-gray-800">
    <input className="mt-0.5 size-4 accent-orange-600" type="checkbox" checked={Boolean(fields[name])}
      onChange={(event) => change(name, event.target.checked)} />
    <span>{children}</span>
  </label>;
}

const travelModes = Object.entries(transportLabels);

function PricingFields({ fields, change, field, nights }) {
  const props = { fields, change };
  const modes = [...new Set([fields.mode, fields.secondMode].filter(Boolean))];
  return <details className={sectionClass}>
    <summary className="cursor-pointer font-medium text-orange-900">Optional price estimates</summary>
    <div className="mt-4 space-y-5">
      <p className="text-sm text-gray-600">Enter prices you already know. A blank amount is unknown. Enter 0 for a known zero cost. Currency is INR (₹).</p>
      <div className="grid gap-4 sm:grid-cols-3">
        {field("direction", "Journey scope", { children: <>
          <option value="">Choose one-way or return</option><option value="one_way">One-way</option><option value="return">Return</option>
        </> })}
        {field("fareScope", "Fare price scope", { children: <>
          <option value="party">Whole party</option><option value="per_traveller">Per traveller</option>
        </> })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {[1, 2].map((index) => <div className="grid gap-3 rounded-lg bg-orange-50 p-3 sm:grid-cols-2" key={index}>
          {field("fare" + index, "Fare option " + index + " (₹)", { inputMode: "decimal", maxLength: 19 })}
          {field("fareMode" + index, "Transport for fare " + index, { children: <>
            <option value="">Choose a mode</option>
            {modes.map((mode) => <option key={mode} value={mode}>{transportLabels[mode]}</option>)}
          </> })}
        </div>)}
      </div>
      {modes.includes("DRIVE") && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {field("fuel", "Fuel price (₹/litre)", { inputMode: "decimal", maxLength: 19 })}
        {field("mileage", "Vehicle mileage (km/L)", { inputMode: "decimal", maxLength: 9 })}
        {field("vehicles", "Vehicle count", { type: "number", min: 1, max: 50, step: 1 })}
        {field("toll", "Tolls per vehicle and leg (₹)", { inputMode: "decimal", maxLength: 19 })}
      </div>}
      <div className="space-y-3">
        <Toggle {...props} name="lodgingNotNeeded">No paid accommodation needed</Toggle>
        {!fields.lodgingNotNeeded && <>
          <p className="text-sm text-gray-600">
            Room rates cover the stay from the trip start date to checkout on the end date.
            {nights !== null ? " " + nights + " accommodation nights." : ""}
          </p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {field("lodgingLabel", "Accommodation name", { maxLength: 100 })}
            {field("lodgingRate", "Rate per room per night (₹)", { inputMode: "decimal", maxLength: 19 })}
            {field("rooms", "Rooms", { type: "number", min: 1, max: 50, step: 1 })}
            {field("occupancy", "Guests per room", { type: "number", min: 1, max: 50, step: 1 })}
          </div>
          <Toggle {...props} name="taxesIncluded">Room rate includes taxes and fees</Toggle>
        </>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {optionalExpenses.map((key) => <Field key={key} name={key} label={expenseLabels[key] + " for the party (₹)"}
          {...props} inputMode="decimal" maxLength={19} />)}
      </div>
    </div>
  </details>;
}

export default function PlannerForm({
  fields, origin, destination, change, changePlace, mapsReady, capabilities,
  busy, saving, error, onCancel, onSubmit,
}) {
  const props = { fields, change };
  const nights = tripNights(fields.startDate, fields.endDate);
  const field = (name, label, options) => <Field {...props} {...options} name={name} label={label} />;
  return <form className="space-y-5" onSubmit={onSubmit} aria-busy={busy}>
    <fieldset className="space-y-5" disabled={busy || saving}>
      <div className="grid gap-4 md:grid-cols-2">
        <PlaceField name="planner-origin" label="Origin" value={origin} onChange={(place) => changePlace("origin", place)}
          isLoaded={mapsReady} inputClass={inputClass} />
        <PlaceField name="planner-destination" label="Destination" value={destination} onChange={(place) => changePlace("destination", place)}
          isLoaded={mapsReady} inputClass={inputClass} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {field("startDate", "Start date", { type: "date", required: true })}
        {field("endDate", "End date", { type: "date", required: true, min: fields.startDate || undefined })}
        {field("people", "Travellers (optional)", { type: "number", min: 1, max: 50, step: 1 })}
        {field("mode", "Preferred transport", { children: travelModes.map(([mode, label]) =>
          <option key={mode} value={mode}>{label}</option>) })}
      </div>
      {nights !== null && <p className="text-sm text-gray-600">{nights + 1} trip days · {nights} possible accommodation nights</p>}
      <details className={sectionClass}>
        <summary className="cursor-pointer font-medium text-orange-900">Preferences and destination time zone</summary>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {field("secondMode", "Alternative transport preference", { children: <>
            <option value="">No additional preference</option>
            {travelModes.filter(([mode]) => mode !== fields.mode).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
          </> })}
          {field("timeZone", "Destination time zone", { placeholder: "Asia/Kolkata", maxLength: 100 })}
          {field("interests", "Interests (comma separated)", { placeholder: "Museums, nature, music", maxLength: 810 })}
          {field("accommodationStyle", "Accommodation preference", { maxLength: 80 })}
          {field("notes", "Trip notes", { maxLength: 400 })}
        </div>
      </details>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={sectionClass}>
          <Toggle {...props} name="budget">Evaluate trip budget (INR)</Toggle>
          <p className="ml-6 mt-1 text-sm text-gray-600">Compare costs where there is enough price evidence.</p>
        </div>
        <div className={sectionClass}>
          <Toggle {...props} name="itinerary">Create a dated itinerary</Toggle>
          <p className="ml-6 mt-1 text-sm text-gray-600">Build a day-by-day plan from the available trip evidence.</p>
        </div>
      </div>
      {fields.budget && <div className="space-y-4">
        <div className="max-w-xs">{field("total", "Total party budget (₹, optional)", { inputMode: "decimal", maxLength: 19 })}</div>
        <PricingFields fields={fields} change={change} field={field} nights={nights} />
      </div>}
      {fields.itinerary && <details className={sectionClass}>
        <summary className="cursor-pointer font-medium text-orange-900">Itinerary options</summary>
        <div className="mt-4 space-y-3">
          <label htmlFor="planner-ideas" className="block text-sm text-gray-700">Places you want to visit (one per line)</label>
          <textarea id="planner-ideas" className={inputClass} rows={3} maxLength={1300}
            value={fields.ideas} onChange={(event) => change("ideas", event.target.value)} />
          {capabilities?.placesDiscovery
            ? <Toggle {...props} name="discover">Look for additional places</Toggle>
            : <p className="text-sm text-gray-600">Additional places discovery is {capabilities === null ? "being checked" : "unavailable"}. You can still enter places above.</p>}
          {capabilities?.aiAssistance
            ? <Toggle {...props} name="ai">Use optional AI assistance to rank available activities</Toggle>
            : <p className="text-sm text-gray-600">The day-by-day planner can run automatically from your travel evidence.</p>}
        </div>
      </details>}
    </fieldset>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    <div className="flex flex-wrap items-center gap-3">
      <button type="submit" className={buttonClass} disabled={busy || saving}>{busy ? "Planning trip…" : "Plan trip"}</button>
      {busy && <>
        <button type="button" className="rounded-lg border border-orange-300 px-4 py-2.5 font-medium text-orange-900" onClick={onCancel}>Cancel request</button>
        <p role="status" className="text-sm text-gray-700">Gathering available travel evidence…</p>
      </>}
    </div>
  </form>;
}
