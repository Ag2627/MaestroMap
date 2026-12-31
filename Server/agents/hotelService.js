import { ApiError } from "../utils/apiError.js";

export function unavailableAmadeus() {
  // The public route remains available for existing clients to detect the provider state.
  throw new ApiError(503, "provider_retired",
    "Amadeus Self-Service has retired. AMADEUS_CLIENT_ID and AMADEUS_CLIENT_SECRET cannot enable live accommodation prices.");
}
