import { compareTrip } from "../services/compareTrip.js";

export async function compareTripDestinations(req, res) {
  const cancellation = new AbortController();
  const cancel = () => { if (!res.writableFinished) cancellation.abort(); };
  res.once("close", cancel);
  try {
    if (res.destroyed) cancellation.abort();
    const comparison = await compareTrip(req.body, { ownerId: req.user.userid, signal: cancellation.signal });
    if (!cancellation.signal.aborted) res.json({ comparison });
  } finally {
    res.off("close", cancel);
  }
}
