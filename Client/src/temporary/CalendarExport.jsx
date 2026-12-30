import { useEffect, useMemo, useRef, useState } from "react";
import { GoogleOAuthProvider, useGoogleLogin, useGoogleOAuth } from "@react-oauth/google";
import { calendarPreview } from "../utils/calendarEvents.js";
import { calendarClient, calendarScope, createExportCalendar, syncCalendar, withCalendarLock } from "../utils/GoogleCalendar.js";

const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
const button = "rounded-md px-3 py-2 font-semibold bg-orange-600 text-white disabled:opacity-50";
const input = "border border-orange-200 rounded-md p-2";
const unconfigured = !googleClientId || /^<[^>]+>$/.test(googleClientId);

function ExportPanel({ trip, ownerId }) {
  const { scriptLoadedSuccessfully } = useGoogleOAuth();
  const [token, setToken] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [startDate, setStartDate] = useState("");
  const [zone, setZone] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [method, setMethod] = useState("popup");
  const [minutes, setMinutes] = useState("60");
  const [reuseId, setReuseId] = useState("");
  const [progress, setProgress] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const operation = useRef(null);
  const linkKey = "maestromap:export-calendar:" + ownerId;
  const [link, setLink] = useState(() => {
    try { return JSON.parse(localStorage.getItem(linkKey)); }
    catch { return { pending: true }; }
  });

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!token) return undefined;
    const timeout = setTimeout(() => setToken(null), Math.max(0, token.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [token]);

  function denied() {
    setConnecting(false);
    setMessage("Google Calendar connection was declined or closed. You can connect again.");
  }

  const login = useGoogleLogin({
    scope: calendarScope, overrideScope: true, include_granted_scopes: false,
    onSuccess: (response) => {
      setConnecting(false);
      if (!response.scope?.split(/\s+/).includes(calendarScope) || !response.access_token || !(Number(response.expires_in) > 0)) {
        setMessage("Calendar permission was not granted. Review the requested permission and reconnect.");
        return;
      }
      setToken({ value: response.access_token, expiresAt: Date.now() + Number(response.expires_in) * 1000 });
      setMessage("");
    },
    onError: denied, onNonOAuthError: denied,
  });

  function connect() {
    setConnecting(true);
    try { login(); }
    catch { denied(); }
  }

  const { preview, previewError } = useMemo(() => {
    if (method !== "none" && !/^\d+$/.test(minutes)) return { previewError: "Enter the reminder offset in whole minutes." };
    const reminders = method === "none" ? [] : [{ method, minutes: Number(minutes) }];
    try { return { preview: calendarPreview(trip, { timeZone: zone.trim(), startDate, allDay, reminders }) }; }
    catch (error) { return { previewError: error.message }; }
  }, [trip, zone, startDate, allDay, method, minutes]);
  const savedZone = trip.snapshot?.results.itinerary?.data?.details.timeZone ?? trip.snapshot?.request?.timeZone;
  const eligible = preview?.rows.filter(({ resource }) => resource).length ?? 0;
  const links = {
    read: () => JSON.parse(localStorage.getItem(linkKey)),
    write(value) {
      if (value) localStorage.setItem(linkKey, JSON.stringify(value));
      else localStorage.removeItem(linkKey);
      setLink(value);
    },
  };

  async function run(action) {
    if (!token || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setMessage("");
    setProgress(null);
    setOutcome(null);
    try {
      await withCalendarLock(linkKey, () => action(calendarClient(token), controller.signal));
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error.code === "expired") setToken(null);
        setMessage(error.message);
      }
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  async function exportEvents(client, signal) {
    const current = links.read();
    if (!current?.id || current.id !== link?.id) throw new Error("The calendar link changed. Reload this trip before exporting.");
    const result = await syncCalendar({
      client, calendarId: current.id, tripId: trip._id, rows: preview.rows, signal, onProgress: setProgress,
    });
    if (signal.aborted) return;
    setOutcome(result);
    if (result.authorisationExpired) setToken(null);
  }

  return (
    <section className="bg-white rounded-xl border border-orange-200 p-5 mt-6 space-y-4">
      <h2 className="text-xl font-bold text-orange-700">Google Calendar export</h2>
      <p className="text-sm text-gray-600">Review the activities and reminders before exporting. Google Calendar manages reminder delivery. Existing events keep their times and reminders.</p>
      <fieldset disabled={busy} className="space-y-4">
        <div className="flex flex-wrap gap-3 items-end">
          {!trip.snapshot && <label className="grid gap-1 text-sm">
            Start date for this undated itinerary <input className={input} type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
          </label>}
          {savedZone ? <p className="text-sm">Destination time zone <strong>{savedZone}</strong></p>
            : <label className="grid gap-1 text-sm">
              Destination time zone <input className={input} placeholder="Asia/Kolkata" value={zone} onChange={(event) => setZone(event.target.value)} />
            </label>}
          <label className="grid gap-1 text-sm">
            Reminder <select className={input} value={method} onChange={(event) => setMethod(event.target.value)}>
              <option value="popup">Popup</option><option value="email">Email</option><option value="none">None</option>
            </select>
          </label>
          {method !== "none" && <label className="grid gap-1 text-sm">
            Minutes before <input className={input + " w-24"} type="number" min="0" max="40320" step="1" value={minutes}
              onChange={(event) => setMinutes(event.target.value)} />
          </label>}
        </div>
        <label className="flex gap-2 items-center text-sm">
          <input type="checkbox" checked={allDay} onChange={(event) => setAllDay(event.target.checked)} /> Include untimed activities as all-day suggestions
        </label>
        {previewError && <p className="text-sm text-gray-600">{previewError}</p>}
        {preview && <>
          <h3 className="font-semibold">Review {eligible} activities in {preview.timeZone}</h3>
          <ul className="text-sm text-gray-700 max-h-60 overflow-auto space-y-2">
            {preview.rows.map((row) => <li key={row.key}>
              <strong>{row.date} {row.title}</strong>{" "}
              {row.skipped ? row.skipped : row.resource.start.date ? "All-day suggestion"
                : new Intl.DateTimeFormat(undefined, { timeZone: preview.timeZone, dateStyle: "medium", timeStyle: "short" })
                  .formatRange(new Date(row.resource.start.dateTime), new Date(row.resource.end.dateTime))}
            </li>)}
          </ul>
          {!preview.rows.length && <p className="text-sm text-gray-600">There are no activities available to export.</p>}
        </>}
        <div className="flex flex-wrap gap-2">
          {!token ? <button className={button} type="button" disabled={connecting || !scriptLoadedSuccessfully} onClick={connect}>
            {connecting ? "Connecting…" : scriptLoadedSuccessfully ? "Connect Google Calendar" : "Loading Google Calendar…"}
          </button> : <button className={button} type="button" onClick={() => setToken(null)}>Disconnect Google Calendar</button>}
          {token && !link && <button className={button} type="button" disabled={!eligible}
            onClick={() => run((client, signal) => createExportCalendar(client, links, preview.timeZone, signal))}>Create MaestroMap calendar</button>}
          {token && link?.id && <button className={button} type="button" disabled={!eligible}
            onClick={() => run(exportEvents)}>Export reviewed activities</button>}
        </div>
        {link?.id && <p className="text-sm text-gray-600">Export calendar linked in this browser. Its association will be verified at export.</p>}
        {link?.pending && <p className="text-sm text-amber-800">Check Google Calendar for “MaestroMap Trips.” Creation was not confirmed. If it exists, link its exact Calendar ID below.</p>}
        {token && <details className="text-sm">
          <summary className="cursor-pointer font-medium">Use an existing MaestroMap calendar</summary>
          <div className="flex flex-wrap gap-2 items-end mt-2">
            <label className="grid gap-1">Calendar ID from Google Calendar settings
              <input className={input} value={reuseId} onChange={(event) => setReuseId(event.target.value)} />
            </label>
            <button className={button} type="button" disabled={!reuseId.trim()} onClick={() => run(async (client, signal) => {
              links.write({ id: await client.verifyCalendar(reuseId.trim(), signal) });
            })}>Verify and link calendar</button>
            {link && <button className="text-orange-800 underline" type="button" onClick={() => run(() => {
              if (window.confirm("Clear the browser link only? Check Google Calendar for an existing export calendar before creating another.")) links.write(null);
            })}>Clear browser link</button>}
          </div>
        </details>}
      </fieldset>
      {busy && <p role="status">{progress
        ? "Exported or checked " + Object.values(progress).reduce((a, b) => a + b, 0) + " of " + preview.rows.length
        : "Waiting for Google Calendar…"}</p>}
      {message && <p role="alert" className="text-red-700">{message}</p>}
      {outcome && <div className="space-y-2 text-sm" aria-live="polite">
        <p>{outcome.created} created, {outcome.existing} already present, {outcome.skipped} skipped, {outcome.failed} failed.</p>
        {outcome.failed > 0 && <>
          <p className="text-amber-800">Export was incomplete. Resolve any issues below and retry on the same calendar.</p>
          <ul>{outcome.results.filter(({ status }) => status === "failed").map(({ key, title, message }) =>
            <li key={key}>{title} — {message}</li>)}</ul>
        </>}
      </div>}
    </section>
  );
}

export default function CalendarExport({ trip, ownerId }) {
  const [scriptFailed, setScriptFailed] = useState(false);
  if (unconfigured || scriptFailed) return <p className="text-sm text-gray-600 mt-4">
    {scriptFailed ? "Google Calendar connection could not load." : "Google Calendar is not configured."}
  </p>;
  return <GoogleOAuthProvider clientId={googleClientId} onScriptLoadError={() => setScriptFailed(true)}>
    <ExportPanel key={ownerId + ":" + trip._id} trip={trip} ownerId={ownerId} />
  </GoogleOAuthProvider>;
}
