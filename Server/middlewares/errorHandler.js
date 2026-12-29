import { ConfigurationError } from "../config/env.js";
import { ApiError, sendError } from "../utils/apiError.js";

export default function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err instanceof ConfigurationError) return sendError(res, 503, "configuration_missing", err.message);
  if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message);
  if (err.status === 413) return sendError(res, 413, "body_too_large", "Request body exceeds the allowed size.");
  if (err.status === 400) return sendError(res, 400, "validation_error", "Invalid request.");
  console.error("Unhandled application error.");
  return sendError(res, 500, "internal_error", "Something went wrong.");
}
