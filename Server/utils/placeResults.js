import { upstreamFailure } from "./providerHttp.js";

export function googlePlaceResults(data) {
  if (data?.status === "ZERO_RESULTS") return [];
  if ((data?.status === undefined || data.status === "OK") && Array.isArray(data?.results)) return data.results;
  throw upstreamFailure();
}
