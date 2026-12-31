import { useEffect, useMemo, useState } from "react";
import { useJsApiLoader } from "@react-google-maps/api";
import { apiFetch, apiPost } from "../../lib/api";
import { buildPlannerRequest, initialPlannerFields, mapsLibraries, operationGate } from "../../lib/planner";
import PlannerForm from "./PlannerForm";
import PlannerResults from "./PlannerResults";

const mapsKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim();


function Planner({ mapsReady = false, ownerId, onSaved }) {
  const [fields, setFields] = useState(initialPlannerFields);
  const [places, setPlaces] = useState({ origin: { name: "" }, destination: { name: "" } });
  const [capabilities, setCapabilities] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [savedId, setSavedId] = useState(null);
  const gate = useMemo(operationGate, []);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    apiFetch("/trip/planner-capabilities", { signal }).then((response) => response.json())
      .then((data) => { if (!controller.signal.aborted) setCapabilities(data); })
      .catch(() => { if (!controller.signal.aborted) setCapabilities({}); });
    return () => {
      controller.abort();
      gate.cancel();
    };
  }, [gate]);

  function clearResult() {
    setResult(null);
    setSavedId(null);
    setError(null);
    setSaveError(null);
  }

  function change(name, value) {
    clearResult();
    setFields((old) => ({ ...old, [name]: value, ...(name === "mode" && old.secondMode === value && { secondMode: "" }) }));
  }

  function changePlace(name, place) {
    clearResult();
    setPlaces((old) => ({ ...old, [name]: place }));
  }

  async function submit(event) {
    event.preventDefault();
    const task = gate.begin();
    if (!task) return;
    clearResult();
    let request;
    try {
      request = buildPlannerRequest({ ...places, fields, capabilities: capabilities ?? {} });
      setBusy(true);
      const signal = AbortSignal.any([task.signal, AbortSignal.timeout(45000)]);
      const response = await apiPost("/trip/plan?snapshot=1&view=planner", request, { signal });
      if (!gate.current(task)) return;
      const draft = response.snapshot && { idempotencyKey: crypto.randomUUID(), snapshot: response.snapshot };
      setResult({ response, request, draft });
    } catch (issue) {
      if (!gate.current(task)) return;
      const message = issue.name === "TimeoutError" ? "Trip planning timed out. Try again when ready."
        : issue instanceof TypeError && !issue.status ? "Unable to reach the planner. Check your connection and try again." : issue.message;
      setError(message);
      if (issue.body?.planner && request) setResult({ response: issue.body, request });
    } finally {
      if (gate.current(task)) {
        gate.finish(task);
        setBusy(false);
      }
    }
  }

  function cancel() {
    gate.cancel();
    setBusy(false);
    setError("Planning cancelled.");
  }

  async function save() {
    if (!result?.draft || savedId) return;
    const task = gate.begin();
    if (!task) return;
    setSaving(true);
    setSaveError(null);
    try {
      const signal = AbortSignal.any([task.signal, AbortSignal.timeout(45000)]);
      const saved = await apiPost("/itinerary/save-plan", result.draft, { signal });
      if (!gate.current(task)) return;
      if (!saved.id) throw new Error("The server did not confirm the save.");
      setSavedId(saved.id);
      onSaved(saved.id, result.draft.snapshot);
    } catch (issue) {
      if (gate.current(task)) setSaveError(issue.name === "TimeoutError" || issue instanceof TypeError
        ? "The save could not be confirmed. Retry to check the same trip." : issue.message);
    } finally {
      if (gate.current(task)) {
        gate.finish(task);
        setSaving(false);
      }
    }
  }

  return <section id="trip-planner" className="scroll-mt-28 space-y-6 rounded-3xl border-2 border-orange-200 bg-white/90 p-5 shadow-lg sm:p-8">
    <div>
      <h2 className="text-2xl font-bold text-gray-900">Plan a trip</h2>
      <p className="mt-1 text-sm text-gray-600">Start with routes, weather and events. Add a budget or a day-by-day itinerary when you need one.</p>
    </div>
    <PlannerForm fields={fields} {...places} change={change} changePlace={changePlace} mapsReady={mapsReady}
      capabilities={capabilities} busy={busy} saving={saving} error={error} onCancel={cancel} onSubmit={submit} />
    {result && <PlannerResults result={result} mapsReady={mapsReady} ownerId={ownerId} saving={saving}
      savedId={savedId} saveError={saveError} onSave={save} />}
  </section>;
}

function PlannerWithMaps(props) {
  const { isLoaded, loadError } = useJsApiLoader({ googleMapsApiKey: mapsKey, libraries: mapsLibraries });
  return <Planner {...props} mapsReady={isLoaded && !loadError} />;
}

export default function UnifiedPlanner(props) {
  return mapsKey && !/^<[^>]+>$/.test(mapsKey) ? <PlannerWithMaps {...props} /> : <Planner {...props} />;
}
